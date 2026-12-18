"""Render the device section of make_pm's Full Template PM using saved evidence."""

import json
import re
from io import BytesIO
from zipfile import ZipFile
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
from docxtpl import DocxTemplate, InlineImage
from docx.shared import Inches
from docx import Document
from docx.oxml import parse_xml
from lxml import etree
from jinja2 import nodes
from jinja2.sandbox import ImmutableSandboxedEnvironment
from PIL import Image
from settings import ZONE, Invalid, roots
from pm.projects import photo_path, MANUAL, REPORT_VALUES

SLOTS = {
    "pic_uptime": "show_version",
    "pic_version": "show_version_gui",
    "pic_ospf_neighbor": "ip_ospf_neigh",
    "pic_ping_gateway": "ping_gw",
    "pic_nxos_utilization": "system_resources",
    "pic_ios_cpu": "proc_cpu",
    "pic_ios_mem": "proc_mem",
    "pic_isis_adjacency": "isis_adjacency",
    "pic_ospf_neighbor_vrf": "ip_ospf_neigh_vrf",
    "pic_ip_interface_vrf": "ip_int_br_vrf",
    "pic_ip_interface": "ip_int_br",
    "pic_summary_bgp": "ip_bgp",
    "pic_storage": "disk_usage",
    "pic_environment_power": "environment_power",
    "pic_environment_fan": "environment_fan",
    "pic_logging": "show_logg",
}


def template_path(base):
    custom = base / "project-template.docx"
    default = Path(roots()[0]).parent / "Full Template PM.docx"
    for path in (custom, default):
        if path.is_file() and path.resolve() == path:
            return path
    return None


def generic_template():
    """Build a neutral, editable report without bundling customer assets."""
    doc = Document()
    doc.add_heading("Preventive Maintenance", 0)
    doc.add_paragraph("{{ project }} · {{ date }} · {{ count }} devices")
    doc.add_paragraph("{%p for dev in devices %}")
    doc.add_heading("{{ dev.no }}. {{ dev.hostname }}", 1)
    doc.add_paragraph("{{ dev.ip }} · {{ dev.location }} · {{ dev.state }}")
    doc.add_paragraph(
        "Model {{ dev.pn }} · Serial {{ dev.sn }} · Rack {{ dev.rack }} · RU {{ dev.ru }}"
    )
    doc.add_paragraph("Version {{ dev.version }} · Uptime {{ dev.uptime }}")
    doc.add_paragraph(
        "CPU {{ dev.cpu }} · Memory {{ dev.mem }} · Storage {{ dev.storage }}"
    )
    for key, label in {
        "pic_fisik_depan": "Front",
        "pic_fisik_belakang": "Back",
        **SLOTS,
    }.items():
        doc.add_heading(label.replace("_", " ").title(), 2)
        doc.add_paragraph("{{ dev." + key + " }}")
    doc.add_paragraph("{%p endfor %}")
    data = BytesIO()
    doc.save(data)
    data.seek(0)
    return data


FIELDS = set(SLOTS) | set(
    "no hostname pn sn ip rack ru loc location cpu mem storage version uptime state pic_fisik_depan pic_fisik_belakang".split()
)


class ReportTemplate(DocxTemplate):
    def map_tree(self, tree):
        # Moving the full body between lxml documents takes minutes on large
        # inventories. Parse the final document in one pass instead.
        part = self.docx.part
        root = part.element
        root.body.clear()
        xml = etree.tostring(root)
        if b"<w:body/>" not in xml:
            return super().map_tree(tree)
        part._element = parse_xml(xml.replace(b"<w:body/>", etree.tostring(tree), 1))
        self.docx = part.document


class ReportEnvironment(ImmutableSandboxedEnvironment):
    """Allow field references and flat device loops in user-supplied templates."""

    def from_string(self, source, *args, **kwargs):
        tree = self.parse(source)
        for node in tree.find_all(nodes.Node):
            if isinstance(node, nodes.For):
                if (
                    not isinstance(node.target, nodes.Name)
                    or node.target.name != "dev"
                    or not isinstance(node.iter, nodes.Name)
                    or node.iter.name != "devices"
                    or node.recursive
                    or node.find(nodes.For)
                ):
                    raise Invalid("Use a single-level for dev in devices loop.")
            elif isinstance(node, nodes.Getattr):
                if (
                    not isinstance(node.node, nodes.Name)
                    or node.node.name != "dev"
                    or node.attr not in FIELDS
                ):
                    raise Invalid(
                        "Unsupported device field. Check the template variables."
                    )
            elif isinstance(node, nodes.Name):
                if node.name not in ("project", "date", "count", "devices", "dev"):
                    raise Invalid("Unknown report variable. Check the Word template.")
            elif not isinstance(node, (nodes.Output, nodes.TemplateData)):
                raise Invalid(
                    "Use simple device fields and loops in the Word template."
                )
        return super().from_string(tree, *args, **kwargs)


def validate_template(data):
    try:
        with ZipFile(BytesIO(data)) as package:
            if sum(i.file_size for i in package.infolist()) > 64 * 1024**2:
                raise Invalid("The expanded template exceeds 64 MiB.")
            if any("vbaproject" in name.lower() for name in package.namelist()):
                raise Invalid("Choose a macro-free DOCX.")
        doc = ReportTemplate(BytesIO(data))
        doc.render(
            {"devices": [{"hostname": "NETROKU_TEMPLATE_TEST"}]},
            jinja_env=ReportEnvironment(autoescape=True),
        )
        preview = BytesIO()
        doc.save(preview)
        if "NETROKU_TEMPLATE_TEST" not in Document(preview)._element.xml:
            raise Invalid("Include {{ dev.hostname }} in the devices loop.")
    except Invalid:
        raise
    except Exception as exc:
        raise Invalid(
            "Unable to render this DOCX. Check the device loop and field syntax."
        ) from exc


def template_fields(base):
    path = template_path(base)
    if not path:
        return FIELDS - {"loc"}
    doc = ReportTemplate(path)
    doc.init_docx()
    return set(re.findall(r"dev\.(\w+)", doc.patch_xml(doc.get_xml()))) & FIELDS


def missing_fields(item, fields, source):
    stats = {**(item["stats"] or {}), **item.get("overrides", {})}
    missing = []
    for field in sorted(fields - {"state", "no"}):
        if field in SLOTS:
            name = SLOTS[field]
            names = [name]
            if name == "ip_ospf_neigh_vrf" and "pic_ospf_neighbor" not in fields:
                names.append("ip_ospf_neigh")
            value = item["manual"].get(name) or (
                source
                and any((source / item["id"] / (n + ".png")).is_file() for n in names)
            )
        else:
            key = {
                "loc": "location",
                "pic_fisik_depan": "front",
                "pic_fisik_belakang": "back",
            }.get(field, field)
            value = item.get(key, stats.get(key))
        if (
            value is None
            or value is False
            or str(value).strip().lower() in ("", "-", "n/a", "unknown")
        ):
            missing.append(field)
    return missing


def render(config, source, out):
    template = template_path(out.parent)
    doc = ReportTemplate(template or generic_template())
    doc.init_docx()
    separate_ospf = re.search(r"dev\.pic_ospf_neighbor\b", doc.get_xml())
    summary = (
        json.loads((source / "summary.json").read_text(encoding="utf8"))
        if source
        else {}
    )

    def picture(path, missing=""):
        if not path or not path.is_file():
            return missing
        with Image.open(path) as img:
            width = min(6.27, 7 * img.width / img.height)
        return InlineImage(doc, str(path), width=Inches(width))

    items = []
    for position, device in enumerate(config["devices"], 1):
        key = device["id"]
        stats = {**summary.get(key, {}), **device.get("overrides", {})}
        item = {
            **device,
            "no": str(position),
            "loc": device["location"],
            "state": stats.get(
                "state",
                "Manual evidence" if device.get("overrides") else "Not collected",
            ),
        }
        if stats.get("missing"):
            item["state"] += " · Missing evidence: " + ", ".join(stats["missing"])
        for field in REPORT_VALUES:
            item[field] = stats.get(field, "N/A")
        for slot, name in SLOTS.items():
            path = source / key / (name + ".png") if source else None
            if (
                name == "ip_ospf_neigh_vrf"
                and source
                and not path.is_file()
                and not separate_ospf
            ):
                path = source / key / "ip_ospf_neigh.png"
            if name in MANUAL:
                manual = photo_path(out.parent, key, name)
                if manual.is_file():
                    path = manual
                    if not stats:
                        item["state"] = "Manual evidence"
            item[slot] = picture(path)
        for side, slot in [
            ("front", "pic_fisik_depan"),
            ("back", "pic_fisik_belakang"),
        ]:
            item[slot] = picture(photo_path(out.parent, key, side), "Photo pending")
        items.append(item)
    doc.render(
        {
            "project": config["name"],
            "devices": items,
            "count": len(items),
            "date": datetime.now(ZoneInfo(ZONE)).strftime("%d %B %Y"),
        },
        jinja_env=ReportEnvironment(autoescape=True),
    )
    doc.save(out / "PM-report.docx")
