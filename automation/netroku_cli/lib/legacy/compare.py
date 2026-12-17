from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill, Border, Side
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


def compare_snapshots(file1, file2):
    before_json = load_json_file(file1)
    after_json = load_json_file(file2)

    hostnames = sorted(set(before_json.keys()) | set(after_json.keys()))
    result = {}
    no_changes = True
    no_change_hosts = []

    progress = Progress(
        SpinnerColumn(),
        TextColumn("[bold cyan]{task.description}"),
        BarColumn(),
        TextColumn("[progress.percentage]{task.percentage:>3.0f}%"),
        TimeElapsedColumn(),
        console=console,
    )

    with progress:
        task = progress.add_task("Comparing legacy devices...", total=len(hostnames))

        for host in hostnames:
            before = before_json.get(host)
            after = after_json.get(host)

            if before is None or after is None:
                result[host] = {
                    "item_changes": {
                        "snapshot_missing": [
                            {
                                "type": "missing snapshot",
                                "item": host,
                                "before": "present" if before else "missing",
                                "after": "present" if after else "missing",
                            }
                        ]
                    },
                    "added_items": {
                        "mac_address_table_added": [],
                        "routing_table_added": [],
                        "arp_table_added": [],
                    },
                    "removed_items": {
                        "mac_address_table_removed": [],
                        "routing_table_removed": [],
                        "arp_table_removed": [],
                    },
                }
                no_changes = False
                progress.advance(task)
                continue

            result[host] = {
                "item_changes": {
                    "interface_changes": [],
                    "mac_address_table_changes": [],
                    "routing_table_changes": [],
                    "arp_table_changes": [],
                },
                "added_items": {
                    "mac_address_table_added": [],
                    "routing_table_added": [],
                    "arp_table_added": [],
                },
                "removed_items": {
                    "mac_address_table_removed": [],
                    "routing_table_removed": [],
                    "arp_table_removed": [],
                },
            }

            host_has_changes = False

            # --- Interfaces comparison ---
            b_intfs = {
                i.get("interface"): i
                for i in (before.get("interfaces") or [])
                if i.get("interface")
            }
            a_intfs = {
                i.get("interface"): i
                for i in (after.get("interfaces") or [])
                if i.get("interface")
            }
            intf_fields = [
                "link_status",
                "protocol_status",
                "description",
                "ip_address",
                "prefix_length",
                "mtu",
                "speed",
                "input_errors",
                "output_errors",
                "crc",
            ]

            for name in sorted(set(b_intfs.keys()) & set(a_intfs.keys())):
                b_i = b_intfs[name]
                a_i = a_intfs[name]
                for f in intf_fields:
                    b_val = str(b_i.get(f, ""))
                    a_val = str(a_i.get(f, ""))
                    if b_val != a_val:
                        result[host]["item_changes"]["interface_changes"].append(
                            {
                                "type": f"{f} changes",
                                "item": name,
                                "before": b_val,
                                "after": a_val,
                            }
                        )
                        host_has_changes = True

            # --- MAC Address Table comparison ---
            def mac_key(x):
                return (str(x.get("vlan_id", "")), str(x.get("mac_address", "")))

            b_macs = {mac_key(m): m for m in (before.get("mac_address_table") or [])}
            a_macs = {mac_key(m): m for m in (after.get("mac_address_table") or [])}

            for key in sorted(b_macs.keys() - a_macs.keys()):
                m = b_macs[key]
                result[host]["removed_items"]["mac_address_table_removed"].append(
                    {"item": m.get("mac_address", ""), "details": m.get("vlan_id", "")}
                )
                host_has_changes = True

            for key in sorted(a_macs.keys() - b_macs.keys()):
                m = a_macs[key]
                result[host]["added_items"]["mac_address_table_added"].append(
                    {"item": m.get("mac_address", ""), "details": m.get("vlan_id", "")}
                )
                host_has_changes = True

            for key in sorted(b_macs.keys() & a_macs.keys()):
                b_m = b_macs[key]
                a_m = a_macs[key]
                for f in ["ports", "type"]:
                    if str(b_m.get(f, "")) != str(a_m.get(f, "")):
                        result[host]["item_changes"][
                            "mac_address_table_changes"
                        ].append(
                            {
                                "type": f"{f} changes",
                                "item": b_m.get("mac_address", ""),
                                "before": b_m.get(f, ""),
                                "after": a_m.get(f, ""),
                            }
                        )
                        host_has_changes = True

            # --- Routing Table comparison ---
            def route_key(x):
                return (
                    str(x.get("vrf", "")),
                    str(x.get("network", "")),
                    str(x.get("prefix_length", "")),
                )

            b_routes = {route_key(r): r for r in (before.get("routing_table") or [])}
            a_routes = {route_key(r): r for r in (after.get("routing_table") or [])}

            for key in sorted(b_routes.keys() - a_routes.keys()):
                r = b_routes[key]
                result[host]["removed_items"]["routing_table_removed"].append(
                    {
                        "item": f"{r.get('network', '')}/{r.get('prefix_length', '')}",
                        "details": f"Next hop IP: {r.get('nexthop_ip', '')}",
                    }
                )
                host_has_changes = True

            for key in sorted(a_routes.keys() - b_routes.keys()):
                r = a_routes[key]
                result[host]["added_items"]["routing_table_added"].append(
                    {
                        "item": f"{r.get('network', '')}/{r.get('prefix_length', '')}",
                        "details": f"Next hop IP: {r.get('nexthop_ip', '')}",
                    }
                )
                host_has_changes = True

            for key in sorted(b_routes.keys() & a_routes.keys()):
                b_r = b_routes[key]
                a_r = a_routes[key]
                for f in ["nexthop_ip", "nexthop_if", "protocol"]:
                    if str(b_r.get(f, "")) != str(a_r.get(f, "")):
                        result[host]["item_changes"]["routing_table_changes"].append(
                            {
                                "type": f"{f} changes",
                                "item": b_r.get("network", ""),
                                "before": b_r.get(f, ""),
                                "after": a_r.get(f, ""),
                            }
                        )
                        host_has_changes = True

            # --- ARP Table comparison ---
            def arp_key(x):
                return (str(x.get("vrf", "")), str(x.get("ip_address", "")))

            b_arps = {arp_key(a): a for a in (before.get("arp_table") or [])}
            a_arps = {arp_key(a): a for a in (after.get("arp_table") or [])}

            for key in sorted(b_arps.keys() - a_arps.keys()):
                a = b_arps[key]
                result[host]["removed_items"]["arp_table_removed"].append(
                    {
                        "item": f"{a.get('ip_address', '')} - {a.get('mac_address', '')}",
                        "details": f"Port: {a.get('interface', '')}",
                    }
                )
                host_has_changes = True

            for key in sorted(a_arps.keys() - b_arps.keys()):
                a = a_arps[key]
                result[host]["added_items"]["arp_table_added"].append(
                    {
                        "item": f"{a.get('ip_address', '')} - {a.get('mac_address', '')}",
                        "details": f"Port: {a.get('interface', '')}",
                    }
                )
                host_has_changes = True

            for key in sorted(b_arps.keys() & a_arps.keys()):
                b_a = b_arps[key]
                a_a = a_arps[key]
                for f in ["mac_address", "interface"]:
                    if str(b_a.get(f, "")) != str(a_a.get(f, "")):
                        result[host]["item_changes"]["arp_table_changes"].append(
                            {
                                "type": f"{f} changes",
                                "item": b_a.get("ip_address", ""),
                                "before": b_a.get(f, ""),
                                "after": a_a.get(f, ""),
                            }
                        )
                        host_has_changes = True

            if not host_has_changes:
                no_change_hosts.append(host)
            else:
                no_changes = False

            progress.advance(task)

    if no_changes:
        console.print("[green]✅ No changes detected between snapshots.[/green]")
        result["__no_changes__"] = {}
    elif no_change_hosts:
        console.print(
            f"[yellow]⚠ No changes for hosts: {', '.join(no_change_hosts)}[/yellow]"
        )

    return result


def save_compare_report(all_results, filepath):
    wb = Workbook()
    default_sheet = wb.active

    # Style definitions
    header_font = Font(bold=True, color="FFFFFF")
    center_align = Alignment(horizontal="center", vertical="center")
    summary_fill = PatternFill(
        start_color="366092", end_color="366092", fill_type="solid"
    )
    changes_fill = PatternFill(
        start_color="4F81BD", end_color="4F81BD", fill_type="solid"
    )
    added_fill = PatternFill(
        start_color="9BBB59", end_color="9BBB59", fill_type="solid"
    )
    removed_fill = PatternFill(
        start_color="C0504D", end_color="C0504D", fill_type="solid"
    )
    thin_border = Border(
        left=Side(style="thin"),
        right=Side(style="thin"),
        top=Side(style="thin"),
        bottom=Side(style="thin"),
    )

    if "__no_changes__" in all_results:
        ws = wb.create_sheet("No Changes")
        ws.append(["Changes"])
        ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=5)
        ws.cell(row=1, column=1).alignment = center_align
        ws.cell(row=1, column=1).font = Font(bold=True)
        ws.append(["Category", "Type", "Item", "Before", "After"])
        ws.append(["no changes", "", "", "", ""])
        _autosize_columns(ws)
        if default_sheet is not None:
            wb.remove(default_sheet)
        wb.save(filepath)
        return

    # --- Summary Sheet ---
    ws_summary = wb.create_sheet("Interface Changes Summary", 0)
    ws_summary.cell(row=1, column=1, value="ALL INTERFACE CHANGES").fill = summary_fill
    ws_summary.cell(row=1, column=1).font = header_font
    ws_summary.cell(row=1, column=1).alignment = center_align
    ws_summary.merge_cells(start_row=1, start_column=1, end_row=1, end_column=6)

    summary_headers = ["Hostname", "Category", "Type", "Item", "Before", "After"]
    for i, h in enumerate(summary_headers):
        cell = ws_summary.cell(row=2, column=i + 1, value=h)
        cell.font = Font(bold=True)
        cell.border = thin_border

    summary_row_idx = 3
    for host, result in all_results.items():
        if host == "__no_changes__":
            continue
        for change in result.get("item_changes", {}).get("interface_changes", []):
            row_data = [
                host,
                "interface changes",
                change.get("type", "").replace("_", " "),
                change.get("item", ""),
                str(change.get("before", "")),
                str(change.get("after", "")),
            ]
            for c_idx, val in enumerate(row_data):
                cell = ws_summary.cell(row=summary_row_idx, column=c_idx + 1, value=val)
                cell.border = thin_border
            summary_row_idx += 1
    _autosize_columns(ws_summary)

    for host, result in all_results.items():
        if host == "__no_changes__" or not host:
            continue
        ws = wb.create_sheet(host[:31])

        # Headers Row 1
        ws.cell(row=1, column=1, value="CHANGES").fill = changes_fill
        ws.cell(row=1, column=1).font = header_font
        ws.cell(row=1, column=1).alignment = center_align
        ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=5)

        ws.cell(row=1, column=7, value="NEW ITEMS").fill = added_fill
        ws.cell(row=1, column=7).font = header_font
        ws.cell(row=1, column=7).alignment = center_align
        ws.merge_cells(start_row=1, start_column=7, end_row=1, end_column=9)

        ws.cell(row=1, column=11, value="REMOVED ITEMS").fill = removed_fill
        ws.cell(row=1, column=11).font = header_font
        ws.cell(row=1, column=11).alignment = center_align
        ws.merge_cells(start_row=1, start_column=11, end_row=1, end_column=13)

        # Headers Row 2
        for i, h in enumerate(["Category", "Type", "Item", "Before", "After"]):
            cell = ws.cell(row=2, column=i + 1, value=h)
            cell.font = Font(bold=True)
            cell.border = thin_border
        for i, h in enumerate(["Category", "Item", "Detail"]):
            cell = ws.cell(row=2, column=i + 7, value=h)
            cell.font = Font(bold=True)
            cell.border = thin_border
            cell = ws.cell(row=2, column=i + 11, value=h)
            cell.font = Font(bold=True)
            cell.border = thin_border

        # Fill Data
        row_idx = 3
        for cat, changes in result.get("item_changes", {}).items():
            for c in changes:
                row_data = [
                    cat.replace("_", " "),
                    c.get("type", "").replace("_", " "),
                    c.get("item", ""),
                    str(c.get("before", "")),
                    str(c.get("after", "")),
                ]
                for i, v in enumerate(row_data):
                    ws.cell(row=row_idx, column=i + 1, value=v).border = thin_border
                row_idx += 1

        row_idx = 3
        for cat, added in result.get("added_items", {}).items():
            for a in added:
                row_data = [
                    cat.replace("_", " "),
                    a.get("item", ""),
                    a.get("details", ""),
                ]
                for i, v in enumerate(row_data):
                    ws.cell(row=row_idx, column=i + 7, value=v).border = thin_border
                row_idx += 1

        row_idx = 3
        for cat, removed in result.get("removed_items", {}).items():
            for r in removed:
                row_data = [
                    cat.replace("_", " "),
                    r.get("item", ""),
                    r.get("details", ""),
                ]
                for i, v in enumerate(row_data):
                    ws.cell(row=row_idx, column=i + 11, value=v).border = thin_border
                row_idx += 1

        _autosize_columns(ws)

    if default_sheet is not None and default_sheet.title == "Sheet":
        wb.remove(default_sheet)
    wb.save(filepath)
