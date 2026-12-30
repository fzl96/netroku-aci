"""Daily wireless controller checklist: web page screenshots in a Word document.

The same run reads clients, access points and redundancy with show commands.
"""

import ipaddress
import re
import tempfile
from collections import Counter
from datetime import datetime
from zoneinfo import ZoneInfo

from docx import Document
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from openpyxl import Workbook

import audit
import wlc_web
from settings import ZONE

CLIENTS = "show wireless client summary detail ipv4"
EXCLUDED = "show wireless exclusionlist"
CHECKS = {
    "cisco_xe": {
        "Access points": "show ap summary",
        "Clients": "show wireless client summary",
        "Redundancy": "show redundancy states",
    },
    "cisco_wlc": {
        "Access points": "show ap summary",
        "Clients": "show client summary",
        "Redundancy": "show redundancy summary",
    },
}
SUMMARY = [
    "Hostname",
    "IP",
    "Access",
    "Access points",
    "Clients",
    "Clients with issues",
]
SUMMARY += ["Excluded clients", "Redundancy", "Not available", "Controller clock"]
SUMMARY += ["Screenshots", "Screenshot problem"]
ISSUES = ["Hostname", "IP", "Client MAC", "Client IP", "SSID", "AP", "State", "Issue"]
MAC = re.compile(r"^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}\b", re.I)


def table(text, first):
    """Rows of a fixed-width table as {heading: value}."""
    lines = text.splitlines()
    head = next((line for line in lines if line.startswith(first)), "")
    starts = [
        (m.start(), m[0].strip())
        for m in re.finditer(r"\S+(?: \S+)*(?=\s{2,}|$)", head)
    ]
    rows = []
    for line in lines:
        if MAC.match(line):
            ends = [s for s, _ in starts[1:]] + [len(line)]
            rows.append({name: line[a:b].strip() for (a, name), b in zip(starts, ends)})
    return rows


def client_issue(row):
    issues = []
    address = row.get("IP Address", "")
    try:
        ip = ipaddress.ip_address(address)
        if ip.is_unspecified:
            issues.append("No IP address")
        elif ip.is_link_local:
            issues.append("Self-assigned address, DHCP failed")
    except ValueError:
        issues.append("No IP address")
    if row.get("State", "Run").lower() != "run":
        issues.append("Stuck in state " + row["State"])
    return "; ".join(issues)


def total(text, pattern):
    match = re.search(pattern + r"\s*[.:]*\s*(\d+)", text or "", re.I)
    return int(match[1]) if match else ""


def redundancy(text):
    if text is None:
        return "Not available"
    peer = re.search(r"peer state\s*[=.]+\s*(?:\d+\s*-\s*)?(.+)", text, re.I)
    return peer[1].strip() if peer else "Not recognized"


def read_controller(device):
    connection, access = audit.connect(device)
    if not connection:
        return access, {}
    try:
        aireos = device["device_type"] == "cisco_wlc"
        clock = "show time" if aireos else audit.CLOCK
        checks = CHECKS[device["device_type"]]
        extra = [] if aireos else [CLIENTS, EXCLUDED]
        session = audit.Session(connection, {clock, *extra, *checks.values()}, clock)
        replies = {title: session.show(command) for title, command in checks.items()}
        found = {
            "missing": [title for title, text in replies.items() if text is None],
            "aps": total(replies["Access points"], r"number of APs"),
            "clients": total(replies["Clients"], r"number of clients"),
            "redundancy": redundancy(replies["Redundancy"]),
            "issues": [],
            "excluded": "",
        }
        if not aireos:
            rows = table(session.show(CLIENTS) or "", "MAC Address")
            found["issues"] = [
                (row, issue) for row in rows if (issue := client_issue(row))
            ]
            excluded = session.show(EXCLUDED)
            if excluded is not None:
                found["excluded"] = sum(
                    bool(MAC.match(line)) for line in excluded.splitlines()
                )
        found["clock"] = session.clock
        return "OK", found
    except Exception:
        return "Session interrupted", {}
    finally:
        connection.disconnect()


def aireos_issues(rows):
    """(issues, excluded clients) from the client table of the AireOS web page."""
    issues, excluded = [], 0
    for mac, ip, ap, _, ssid, _, _, status, authenticated, *_ in rows:
        row = {"MAC Address": mac, "IP Address": ip, "SSID": ssid, "AP Name": ap}
        found = [issue] if (issue := client_issue(row)) else []
        if status.lower() == "excluded":
            excluded += 1
        elif status.lower() != "associated":
            found.append("Status " + status)
        if authenticated.lower() == "no":
            found.append("Not authenticated")
        if found:
            issues.append(({**row, "State": status}, "; ".join(found)))
    return issues, excluded


def new_document():
    document = Document()
    for section in document.sections:
        section.page_width, section.page_height = Inches(8.5), Inches(11)
        for side in ("left", "right", "top", "bottom"):
            setattr(section, side + "_margin", Inches(1))
    for name, size, before, after, color in (
        ("Normal", 11, 0, 0, None),
        ("Heading 1", 20, 20, 6, "000000"),
        ("Heading 3", 14, 16, 4, "434343"),
    ):
        style = document.styles[name]
        fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
        for key in list(fonts.attrib):
            del fonts.attrib[key]
        for key in ("ascii", "hAnsi", "cs", "eastAsia"):
            fonts.set(qn("w:" + key), "Arial")
        style.font.size = Pt(size)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.line_spacing = 1.15
        if color:
            style.font.color.rgb = RGBColor.from_string(color)
    return document


def run(config, out, result, map_devices, record):
    devices = config["devices"]["Controllers"]
    workers = config["workers"]["Controllers"]
    now = datetime.now(ZoneInfo(ZONE))
    document = new_document()
    summary, issues, states = [], [], Counter()
    with tempfile.TemporaryDirectory() as folder:
        # One after the other: AireOS slows down with a web and a CLI session at once.
        # The command line comes first because it finds the account that works.
        readings = map_devices(devices, workers, read_controller)
        pages = wlc_web.screenshots(devices, workers, folder)
        for number, ((device, outcome), page) in enumerate(zip(readings, pages), 1):
            access, found = outcome or ("Session interrupted", {})
            name, shots, error = device["hostname"], page["shots"], page["error"]
            if found and page["clients"] is not None:
                found["issues"], found["excluded"] = aireos_issues(page["clients"])
            record(result, "Controllers", device, access == "OK" and not error)
            missing = list(found.get("missing", []))
            if (
                found
                and device["device_type"] == "cisco_wlc"
                and page["clients"] is None
            ):
                missing.append("Client details")
            summary.append(
                [name, device["ip"], access]
                + [found.get("aps", ""), found.get("clients", "")]
                + [len(found["issues"]) if found else "", found.get("excluded", "")]
                + [found.get("redundancy", ""), ", ".join(missing)]
                + [found.get("clock", ""), len(shots), error]
            )
            states["aps"] += found.get("aps") or 0
            states["clients"] += found.get("clients") or 0
            states["screenshots"] += len(shots)
            for row, issue in found.get("issues", []):
                issues.append(
                    [name, device["ip"], row.get("MAC Address", "")]
                    + [
                        row.get(k, "")
                        for k in ("IP Address", "SSID", "AP Name", "State")
                    ]
                    + [issue]
                )
            document.add_heading(f"{number}. {name} ({device['ip']})", 1)
            for title, path in shots:
                document.add_heading(title, 3)
                document.add_picture(str(path), width=Inches(6.2))
            if error:
                text = f"Not captured automatically: {error}."
                document.add_paragraph().add_run(text).bold = True
        # The images are embedded, so save before their folder is removed.
        document.save(out / f"Daily Checklist WLC - {now:%d_%m_%Y}.docx")
    result["metrics"] = {
        "screenshots": states["screenshots"],
        "access points": states["aps"],
        "clients": states["clients"],
        "clients with issues": len(issues),
    }
    book = Workbook()
    book.remove(book.active)
    audit.add_sheet(book, "Summary", SUMMARY, summary)
    if issues:
        audit.add_sheet(book, "Client issues", ISSUES, issues)
    book.save(out / "wlc-checklist.xlsx")
