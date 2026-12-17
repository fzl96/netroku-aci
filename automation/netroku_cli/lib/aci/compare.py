import re
from openpyxl import Workbook
from openpyxl.styles import Alignment
from openpyxl.utils import get_column_letter
from openpyxl.cell.cell import MergedCell
from rich.console import Console
from rich.progress import (
    Progress,
    SpinnerColumn,
    BarColumn,
    TextColumn,
    TimeElapsedColumn,
)

from netroku_cli.lib.utils import load_json_file

console = Console()


def _autosize_columns(ws, padding=2, min_width=12, max_width=80):
    widths = {}
    for row in ws.iter_rows():
        for cell in row:
            if isinstance(cell, MergedCell):
                continue
            col_letter = get_column_letter(cell.column)
            val = "" if cell.value is None else str(cell.value)
            longest = max((len(line) for line in val.splitlines()), default=0)
            widths[col_letter] = max(widths.get(col_letter, 0), longest)
    for col, w in widths.items():
        ws.column_dimensions[col].width = max(min(w + padding, max_width), min_width)


def sanitize_sheet_title(title: str, max_len: int = 31) -> str:
    invalid_chars = set(":/\\?*[]")
    cleaned = "".join(ch for ch in title if ch not in invalid_chars)
    return cleaned[:max_len].strip() or "Sheet"


def unique_sheet_title(base: str, used: set, max_len: int = 31) -> str:
    title = sanitize_sheet_title(base, max_len=max_len)
    if title not in used:
        used.add(title)
        return title
    suffix = 1
    while True:
        suffix_str = f"~{suffix}"
        trimmed = title[: max_len - len(suffix_str)]
        candidate = f"{trimmed}{suffix_str}"
        if candidate not in used:
            used.add(candidate)
            return candidate
        suffix += 1


def normalize_faults(faults):
    out = {}
    for f in faults:
        attr = f.get("faultInst", {}).get("attributes", {})
        dn = attr.get("dn")
        if not dn:
            continue
        out[dn] = {
            "dn": dn,
            "code": attr.get("code", ""),
            "created": attr.get("created", ""),
            "severity": attr.get("severity", ""),
            "descr": attr.get("descr", ""),
        }
    return out


def _extract_node(dn: str) -> str:
    for part in dn.split("/"):
        if part.startswith("node-"):
            return part
    return ""


def summarize_ethpm_interfaces(data):
    # Key by "node|intf" to avoid collisions across nodes (every leaf has eth1/1, eth1/2, …)
    result = {}
    for item in data:
        attrs = item.get("ethpmPhysIf", {}).get("attributes", {})
        dn = attrs.get("dn", "")
        oper = attrs.get("operSt")
        qual = attrs.get("operStQual")
        if "phys-[" in dn:
            intf = dn.split("phys-[")[-1].split("]")[0]
            node = _extract_node(dn)
            if oper:
                key = f"{node}|{intf}" if node else intf
                result[key] = f"{oper} ({qual})" if qual else oper
    return result


def summarize_interfaces(l1_data, ethpm_data):
    # Key by "node|intf" so interfaces on different nodes never overwrite each other
    l1_map = {}
    for item in l1_data:
        attrs = item.get("l1PhysIf", {}).get("attributes", {})
        dn = attrs.get("dn", "")
        intf = attrs.get("id")
        node = _extract_node(dn)
        if intf:
            key = f"{node}|{intf}" if node else intf
            l1_map[key] = {"cfg": attrs.get("switchingSt", "unknown")}

    ethpm_map = summarize_ethpm_interfaces(ethpm_data)
    merged = {}
    for key, info in l1_map.items():
        oper_state = ethpm_map.get(key, "unknown")
        merged[key] = {"status": f"{info['cfg']} / {oper_state}"}
    return merged


def summarize_interface_errors(interface_errors):
    summary = {}
    for entry in interface_errors:
        dn = entry.get("dn")
        crc = int(entry.get("crc", 0))
        input_discards = int(entry.get("inputDiscards", 0))
        if dn:
            summary[dn] = crc + input_discards
    return summary


def extract_interface_from_dn(dn):
    match = re.search(r"node-(\d+).*phys-\[(.*?)\]", dn)
    if match:
        node_id = f"node-{match.group(1)}"
        port = match.group(2)
        return node_id, port
    return None, None


def parse_urib_dn(dn):
    node = ""
    domain = ""
    prefix = ""
    parts = dn.split("/")
    for p in parts:
        if p.startswith("node-"):
            node = p
        elif p.startswith("dom-"):
            domain = p.replace("dom-", "")
    if "rt-[" in dn:
        prefix = dn.split("rt-[", 1)[1].rstrip("]")
    return node, domain, prefix


def compare_aci_snapshots(file1, file2):
    before_json = load_json_file(file1)
    after_json = load_json_file(file2)

    apics = sorted(set(before_json.keys()) & set(after_json.keys()))
    result = {}

    progress = Progress(
        SpinnerColumn(),
        TextColumn("[bold cyan]{task.description}"),
        BarColumn(),
        TimeElapsedColumn(),
        console=console,
    )

    with progress:
        task = progress.add_task("Comparing ACI snapshots...", total=len(apics))
        for apic in apics:
            before = before_json.get(apic, {})
            after = after_json.get(apic, {})
            if not before or not after:
                progress.advance(task)
                continue

            result[apic] = {}
            result[apic]["fabric_health"] = {
                "before": before.get("fabric_health"),
                "after": after.get("fabric_health"),
            }

            # Faults
            before_faults = normalize_faults(before.get("faults", []))
            after_faults = normalize_faults(after.get("faults", []))
            result[apic]["new_faults"] = [
                after_faults[dn]
                for dn in sorted(after_faults.keys() - before_faults.keys())
            ]
            result[apic]["cleared_faults"] = [
                before_faults[dn]
                for dn in sorted(before_faults.keys() - after_faults.keys())
            ]

            # Endpoints
            def get_ep_map(data):
                return {
                    ep["mac"]: {
                        k: ep.get(k, "")
                        for k in [
                            "node",
                            "interface",
                            "mac",
                            "vlan",
                            "epg_descr",
                            "dn",
                            "ip",
                        ]
                    }
                    for ep in data.get("endpoints", [])
                }

            before_eps = get_ep_map(before)
            after_eps = get_ep_map(after)
            result[apic]["new_endpoints"] = [
                after_eps[mac] for mac in sorted(after_eps.keys() - before_eps.keys())
            ]
            result[apic]["missing_endpoints"] = [
                before_eps[mac] for mac in sorted(before_eps.keys() - after_eps.keys())
            ]

            # Interface status
            before_intfs = summarize_interfaces(
                before.get("interfaces", []), before.get("interface_errors", [])
            )
            after_intfs = summarize_interfaces(
                after.get("interfaces", []), after.get("interface_errors", [])
            )

            status_changed = []
            for k in before_intfs.keys() & after_intfs.keys():
                if before_intfs[k]["status"] != after_intfs[k]["status"]:
                    node_part, intf_part = k.split("|", 1) if "|" in k else ("", k)
                    status_changed.append(
                        f"{intf_part}|{node_part}|{before_intfs[k]['status']} \u279c {after_intfs[k]['status']}"
                    )

            result[apic]["interface_changes"] = {
                "status_changed": status_changed,
                "missing": sorted(set(before_intfs) - set(after_intfs)),
                "new": sorted(set(after_intfs) - set(before_intfs)),
            }

            # Pre-calculate maps for error detail reporting
            interfaces_map = {}
            po_map = {}
            for item in after.get("interfaces", []):
                attr = item.get("l1PhysIf", {}).get("attributes", {})
                dn = attr.get("dn", "")
                node = next(
                    (p for p in dn.split("/") if p.startswith("node-")), "unknown"
                )
                interfaces_map[f"{node}-{attr.get('id', '')}"] = {
                    "node": node,
                    "id": attr.get("id", ""),
                    "descr": attr.get("descr", ""),
                }

            for po in after.get("pc_aggr", []):
                attr = po.get("pcAggrIf", {}).get("attributes", {})
                dn = attr.get("dn", "")
                node = next(
                    (p for p in dn.split("/") if p.startswith("node-")), "unknown"
                )
                po_map[f"{node}-{attr.get('id', '')}"] = {
                    "node": node,
                    "id": attr.get("id", ""),
                    "name": attr.get("name", ""),
                }

            attr_field_map = {
                "rmonEtherStats": "cRCAlignErrors",
                "rmonEgrCounters": "bufferdroppkts",
                "rmonIfOut": "errors",
            }

            def get_error_changes(before_list, after_list, attr_name, key_field="dn"):
                err_field = attr_field_map.get(attr_name, "errors")

                def get_err_map(data):
                    out = {}
                    for e in data:
                        inner = e.get(attr_name, {}).get("attributes", {})
                        dn = inner.get(key_field)
                        if dn:
                            out[dn] = int(inner.get(err_field, 0))
                    return out

                b_map, a_map = get_err_map(before_list), get_err_map(after_list)
                changes = []
                for dn in set(b_map.keys()) | set(a_map.keys()):
                    b, a = b_map.get(dn, 0), a_map.get(dn, 0)
                    if a > b:
                        node, port = extract_interface_from_dn(dn)
                        if not node:
                            continue
                        safe_port = (
                            po_map.get(f"{node}-{port}", {}).get("name", port)
                            if port and port.startswith("po")
                            else port
                        )
                        changes.append(
                            {
                                "before": b,
                                "after": a,
                                "node": node,
                                "interface": safe_port,
                                "interface_descr": interfaces_map.get(
                                    f"{node}-{port}", {}
                                ).get("descr", ""),
                                "endpoints": [
                                    ep
                                    for ep in after_eps.values()
                                    if ep["node"] == node.split("-")[1]
                                    and ep["interface"] == port
                                ],
                            }
                        )
                return changes

            result[apic]["crc_error_changes"] = get_error_changes(
                before.get("crc_errors", []),
                after.get("crc_errors", []),
                "rmonEtherStats",
            )
            result[apic]["drop_error_changes"] = get_error_changes(
                before.get("drop_errors", []),
                after.get("drop_errors", []),
                "rmonEgrCounters",
            )
            result[apic]["output_error_changes"] = get_error_changes(
                before.get("output_errors", []),
                after.get("output_errors", []),
                "rmonIfOut",
            )

            # URIB Route
            b_routes = {
                r["uribv4Route"]["attributes"]["dn"]
                for r in before.get("urib_routes", [])
            }
            a_routes = {
                r["uribv4Route"]["attributes"]["dn"]
                for r in after.get("urib_routes", [])
            }
            result[apic]["urib_route_changes"] = {
                "missing": sorted(b_routes - a_routes),
                "new": sorted(a_routes - b_routes),
            }

            progress.advance(task)
    return result


def _write_site_header(ws, apic, col_count):
    from openpyxl.styles import Font, PatternFill

    ws.append([])
    header_row = ws.max_row + 1
    ws.append([apic])
    ws.merge_cells(
        start_row=header_row,
        start_column=1,
        end_row=header_row,
        end_column=col_count,
    )
    cell = ws.cell(row=header_row, column=1)
    cell.font = Font(bold=True, size=13, color="FFFFFF")
    cell.fill = PatternFill(start_color="4472C4", end_color="4472C4", fill_type="solid")
    cell.alignment = Alignment(horizontal="center", vertical="center")


def save_aci_compare_report(all_result, filepath):
    wb = Workbook()
    default_sheet = wb.active
    if default_sheet is not None:
        wb.remove(default_sheet)

    align_center = Alignment(horizontal="center", vertical="center", wrap_text=True)

    # General
    ws_general = wb.create_sheet("General")
    ws_general.append(["Site", "Category", "Item", "Details"])

    # Fault Changes
    ws_faults = wb.create_sheet("Fault Changes")
    ws_faults.append(
        ["Site", "Category", "Code", "Severity", "DN", "Description", "Created"]
    )

    # Route Changes
    ws_routes = wb.create_sheet("Route Changes")
    ws_routes.append(["Site", "Category", "Node", "Domain / VRF", "Prefix", "DN"])

    # Interface Errors
    ws_errors = wb.create_sheet("Interface Errors")
    ws_errors.append(
        [
            "Site",
            "Category",
            "Node",
            "Interface",
            "Description",
            "Before",
            "After",
            "Mac",
            "IP",
            "VLAN",
            "EPG Description",
        ]
    )

    # Interface Status
    ws_intf_status = wb.create_sheet("Interface Status")
    ws_intf_status.append(["Site", "Category", "Interface", "Node", "Before", "After"])

    # Endpoints
    ws_endpoints = wb.create_sheet("Endpoints")
    ws_endpoints.append(
        [
            "Site",
            "Category",
            "Endpoint",
            "Mac",
            "IP address",
            "Switch",
            "Interface",
            "VLAN",
            "Description",
        ]
    )

    for apic, result in all_result.items():
        # General
        _write_site_header(ws_general, apic, 4)
        fh = result.get("fabric_health", {})
        ws_general.append([apic, "Fabric Health", "Before", fh.get("before", "N/A")])
        ws_general.append([apic, "Fabric Health", "After", fh.get("after", "N/A")])

        # Faults
        _write_site_header(ws_faults, apic, 7)
        for f in result.get("new_faults", []):
            ws_faults.append(
                [
                    apic,
                    "New Fault",
                    f.get("code", ""),
                    f.get("severity", ""),
                    f.get("dn", ""),
                    f.get("descr", ""),
                    f.get("created", ""),
                ]
            )
        for f in result.get("cleared_faults", []):
            ws_faults.append(
                [
                    apic,
                    "Cleared Fault",
                    f.get("code", ""),
                    f.get("severity", ""),
                    f.get("dn", ""),
                    f.get("descr", ""),
                    f.get("created", ""),
                ]
            )

        # Routes
        _write_site_header(ws_routes, apic, 6)
        urib = result.get("urib_route_changes", {})
        for dn in urib.get("new", []):
            ws_routes.append([apic, "New Route", *parse_urib_dn(dn), dn])
        for dn in urib.get("missing", []):
            ws_routes.append([apic, "Missing Route", *parse_urib_dn(dn), dn])

        # Interface Status
        _write_site_header(ws_intf_status, apic, 6)
        intf_changes = result.get("interface_changes", {})
        for entry in intf_changes.get("status_changed", []):
            parts = entry.split("|", 2)
            if len(parts) == 3:
                intf, node, status_str = parts
                before_st, after_st = "", ""
                if " \u279c " in status_str:
                    before_st, after_st = status_str.split(" \u279c ", 1)
                ws_intf_status.append([apic, "Status Changed", intf, node, before_st, after_st])
        for key in intf_changes.get("missing", []):
            node_part, intf_part = key.split("|", 1) if "|" in key else ("", key)
            ws_intf_status.append([apic, "Missing", intf_part, node_part, "", ""])
        for key in intf_changes.get("new", []):
            node_part, intf_part = key.split("|", 1) if "|" in key else ("", key)
            ws_intf_status.append([apic, "New", intf_part, node_part, "", ""])

        # Interface Errors
        _write_site_header(ws_errors, apic, 11)

        def write_errors(ws, site, category, changes):
            for entry in changes:
                start_row = ws.max_row + 1
                endpoints = entry.get("endpoints", [])
                if endpoints:
                    for ep in endpoints:
                        ws.append(
                            [
                                site,
                                category,
                                entry["node"],
                                entry["interface"],
                                entry["interface_descr"],
                                entry["before"],
                                entry["after"],
                                ep.get("mac", ""),
                                ep.get("ip", ""),
                                ep.get("vlan", ""),
                                ep.get("epg_descr", ""),
                            ]
                        )
                    end_row = ws.max_row
                    for col in range(1, 8):
                        ws.merge_cells(
                            start_row=start_row,
                            start_column=col,
                            end_row=end_row,
                            end_column=col,
                        )
                        ws.cell(row=start_row, column=col).alignment = align_center
                else:
                    ws.append(
                        [
                            site,
                            category,
                            entry["node"],
                            entry["interface"],
                            entry["interface_descr"],
                            entry["before"],
                            entry["after"],
                            "",
                            "",
                            "",
                            "",
                        ]
                    )
                    for col in range(1, 12):
                        ws.cell(row=ws.max_row, column=col).alignment = align_center

        write_errors(ws_errors, apic, "CRC Changes", result.get("crc_error_changes", []))
        write_errors(
            ws_errors, apic, "Drop Changes", result.get("drop_error_changes", [])
        )
        write_errors(
            ws_errors,
            apic,
            "Output Error Changes",
            result.get("output_error_changes", []),
        )

        # Endpoints
        _write_site_header(ws_endpoints, apic, 9)
        for ep in result.get("new_endpoints", []):
            ws_endpoints.append(
                [
                    apic,
                    "New Endpoints",
                    ep.get("dn", ""),
                    ep.get("mac", ""),
                    ep.get("ip", ""),
                    ep.get("node", ""),
                    ep.get("interface", ""),
                    ep.get("vlan", ""),
                    ep.get("epg_descr", ""),
                ]
            )
        for ep in result.get("missing_endpoints", []):
            ws_endpoints.append(
                [
                    apic,
                    "Missing Endpoints",
                    ep.get("dn", ""),
                    ep.get("mac", ""),
                    ep.get("ip", ""),
                    ep.get("node", ""),
                    ep.get("interface", ""),
                    ep.get("vlan", ""),
                    ep.get("epg_descr", ""),
                ]
            )

    # Apply formatting to all sheets
    for ws in wb.worksheets:
        # Wrap text for fault DN/description columns
        if ws.title == "Fault Changes":
            for row in ws.iter_rows(min_row=2):
                if isinstance(row[0], MergedCell):
                    continue
                if row[4].value and row[4].value not in ("DN",):
                    row[4].alignment = Alignment(wrap_text=True)
                if row[5].value and row[5].value not in ("Description",):
                    row[5].alignment = Alignment(wrap_text=True)
                    ws.row_dimensions[row[0].row].height = 60
        _autosize_columns(ws)

    wb.save(filepath)
