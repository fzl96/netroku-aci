import logging
import os
import openpyxl
from openpyxl.styles import Alignment
from openpyxl.utils import get_column_letter
from netmiko import (
    ConnectHandler,
    NetMikoAuthenticationException,
    NetMikoTimeoutException,
)
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Any, Optional
from netroku_cli.lib.utils import resolve_path

# Point Netmiko TextFSM to the bundled templates
os.environ["NET_TEXTFSM"] = str(resolve_path("ntc_templates"))

ENDPOINT_CONN_TIMEOUT = 30
ENDPOINT_AUTH_TIMEOUT = 30
ENDPOINT_BANNER_TIMEOUT = 30


def quiet_paramiko_transport_logs() -> None:
    """Suppress noisy Paramiko transport tracebacks for expected SSH failures."""
    logging.getLogger("paramiko.transport").setLevel(logging.CRITICAL)


def connect_to_device(creds: Dict[str, str]) -> Optional[Any]:
    """Connect to a device using Netmiko."""
    quiet_paramiko_transport_logs()
    hostname = creds.get("hostname", creds.get("ip", "unknown"))
    params = {
        "device_type": creds["device_type"],
        "ip": creds["ip"],
        "username": creds["username"],
        "password": creds["password"],
        "secret": creds["password"],
        "fast_cli": False,
        "conn_timeout": ENDPOINT_CONN_TIMEOUT,
        "auth_timeout": ENDPOINT_AUTH_TIMEOUT,
        "banner_timeout": ENDPOINT_BANNER_TIMEOUT,
    }

    try:
        device = ConnectHandler(**params)
        device.enable()
        return device
    except NetMikoTimeoutException:
        print(f"  [timeout] {hostname} ({creds['ip']})")
        return None
    except NetMikoAuthenticationException:
        print(f"  [auth failed] {hostname} ({creds['ip']})")
        return None
    except Exception as e:
        print(f"  [error] {hostname} ({creds['ip']}): {e}")
        return None


def to_short_name(intf_name: str) -> str:
    """Convert full interface name to short form."""
    replacements = {
        "HundredGigE": "Hu",
        "FortyGigabitEthernet": "Fo",
        "TwentyFiveGigE": "Twe",
        "TwoGigabitEthernet": "TwoGi",
        "FiveGigabitEthernet": "FiveGi",
        "GigabitEthernet": "Gi",
        "TenGigabitEthernet": "Te",
        "FastEthernet": "Fa",
        "Ethernet": "Eth",
        "Serial": "Se",
        "port-channel": "Po",
        "Port-channel": "Po",
        "Vlan": "Vl",
        "Tunnel": "Tu",
        "Loopback": "Lo",
        "Management": "Mgmt",
    }

    for long_name, short_name in replacements.items():
        if intf_name.startswith(long_name):
            return intf_name.replace(long_name, short_name, 1)

    return intf_name


def to_standard_mac(cisco_mac: str) -> str:
    """Convert Cisco MAC format to standard colon-separated format."""
    if not cisco_mac:
        return ""
    clean_hex = cisco_mac.replace(".", "").lower()
    standard_mac = ":".join(clean_hex[i : i + 2] for i in range(0, len(clean_hex), 2))
    return standard_mac


def process_vlans(vlans: List[Dict[str, Any]]) -> Dict[str, Dict[str, str]]:
    """Process VLAN list into a lookup dictionary."""
    if not isinstance(vlans, list):
        return {}

    vlan_lookup = {}
    for vlan in vlans:
        if not isinstance(vlan, dict):
            continue
        vlan_id = vlan.get("vlan_id", "")
        vlan_lookup[vlan_id] = {
            "vlan_name": vlan.get("vlan_name", ""),
            "status": vlan.get("status", ""),
        }
    return vlan_lookup


def process_mac(
    macs: Any, vlan: List[Dict[str, Any]], f5_arp: Dict[str, Dict[str, str]]
) -> Dict[str, List[Dict[str, Any]]]:
    """Process MAC address table and enrich with F5 ARP and VLAN info."""
    if not isinstance(macs, list):
        return {}
    vlans = process_vlans(vlan)

    mac_lookup = defaultdict(list)

    for m in macs:
        if not isinstance(m, dict):
            continue

        cisco_mac = m.get("mac_address") or m.get("destination_address")
        if not cisco_mac:
            continue

        raw_ports = m.get("ports") or m.get("destination_port") or []
        if isinstance(raw_ports, str):
            ports = [p.strip() for p in raw_ports.split(",") if p.strip()]
        elif isinstance(raw_ports, list):
            ports = [str(p).strip() for p in raw_ports if str(p).strip()]
        else:
            ports = []

        if not ports:
            continue

        vlan_id = str(m.get("vlan") or m.get("vlan_id") or "")
        std_mac_key = to_standard_mac(str(cisco_mac))
        arp_info = f5_arp.get(std_mac_key)
        vlan_info = vlans.get(vlan_id, {})

        normalized = dict(m)
        normalized["mac_address"] = cisco_mac
        normalized["vlan"] = vlan_id
        normalized["ip"] = arp_info.get("ip", "") if arp_info else "N/A"
        normalized["vlan_name"] = vlan_info.get("vlan_name", "")

        for port in ports:
            clean_port = port.split("(")[0]
            mac_lookup[clean_port].append(normalized)

    return mac_lookup


def build_switchport_lookup(switchports: Any) -> Dict[str, Dict[str, str]]:
    """Build a lookup from interface name to switchport mode and access VLAN."""
    lookup = {}
    if not isinstance(switchports, list):
        return lookup
    for sp in switchports:
        if not isinstance(sp, dict):
            continue
        name = sp.get("interface", "")
        if not name:
            continue
        mode = (sp.get("mode") or sp.get("admin_mode") or "").strip().lower()
        access_vlan = str(sp.get("access_vlan", ""))
        if "trunk" in mode:
            port_vlan = "trunk"
        elif "access" in mode or "static" in mode:
            port_vlan = access_vlan
        else:
            port_vlan = ""
        lookup[name] = {"mode": mode, "port_vlan": port_vlan}
    return lookup


def process_interface(
    intfs: Any,
    macs: Any,
    vlans: List[Dict[str, Any]],
    f5_arp: Dict[str, Dict[str, str]],
    switchport_lookup: Optional[Dict[str, Dict[str, str]]] = None,
) -> List[Dict[str, Any]]:
    """Process interface data and merge with MAC/endpoint information."""
    if not isinstance(intfs, list):
        return []
    if switchport_lookup is None:
        switchport_lookup = {}

    data = []
    mac_lookup = process_mac(macs, vlans, f5_arp)
    for intf in intfs:
        if not isinstance(intf, dict):
            continue

        name = intf.get("interface", "")
        if "nve" in name:
            continue

        lookup_name = to_short_name(name)
        interface_macs = mac_lookup.get(lookup_name, [])

        admin_state = intf.get("admin_state")
        if admin_state:
            admin_st = admin_state
            oper_st = intf.get("link_status", "")
        else:
            admin_st = intf.get("link_status", "")
            oper_st = intf.get("protocol_status", "") or intf.get("link_status", "")
        crc_value = str(intf.get("crc", "")).strip() or "0"

        # Speed
        speed = intf.get("speed", "")

        # Switchport VLAN / mode
        sp_info = switchport_lookup.get(lookup_name, {})
        port_vlan = sp_info.get("port_vlan", "")
        if not port_vlan and intf.get("ip_address", ""):
            port_vlan = "routed"

        data.append(
            {
                "interface": intf.get("interface", ""),
                "description": intf.get("description", ""),
                "ip_address": intf.get("ip_address", ""),
                "speed": speed,
                "port_vlan": port_vlan,
                "admin_st": admin_st,
                "oper_st": oper_st,
                "crc": crc_value,
                "endpoints": interface_macs,
            }
        )

    return data


def process_device(
    device: Dict[str, str], f5_arp: Dict[str, Dict[str, str]]
) -> Optional[List[Dict[str, Any]]]:
    """Process a single device and return interface/endpoint data."""
    conn = connect_to_device(device)
    if not conn:
        return None

    try:
        show_mac = conn.send_command("show mac address-table", use_textfsm=True)
        show_intf = conn.send_command("show interface", use_textfsm=True)
        show_vlan = conn.send_command("show vlan brief", use_textfsm=True)
        if not isinstance(show_vlan, list):
            show_vlan = conn.send_command("show vlan", use_textfsm=True)
        if not isinstance(show_vlan, list):
            show_vlan = []
        show_switchport = conn.send_command(
            "show interface switchport", use_textfsm=True
        )
        sp_lookup = build_switchport_lookup(show_switchport)

        result = process_interface(show_intf, show_mac, show_vlan, f5_arp, sp_lookup)
        return result
    except Exception as e:
        hostname = device.get("hostname", device.get("ip", "unknown"))
        print(f"  [command error] {hostname}: {e}")
        return []
    finally:
        conn.disconnect()


def save_to_excel(site_data: Dict[str, Dict[str, Any]], output_path: Path) -> None:
    """Save site endpoint data to an Excel file."""
    wb = openpyxl.Workbook()

    if "Sheet" in wb.sheetnames:
        wb.remove(wb["Sheet"])

    headers = [
        "Interface",
        "Description",
        "IP Address",
        "Speed",
        "VLAN/Mode",
        "Admin State",
        "Oper State",
        "CRC",
        "MAC",
        "IP",
        "VLAN",
        "VLAN Name",
    ]

    for hostname, device_data in site_data.items():
        sheet_name = hostname[:31]
        ws = wb.create_sheet(title=sheet_name)
        ws.append(headers)

        current_row = 2

        for intf in device_data["interfaces"]:
            if_name = intf.get("interface", "")
            desc = intf.get("description", "")
            ip_addr = intf.get("ip_address", "")
            speed = intf.get("speed", "")
            port_vlan = intf.get("port_vlan", "")
            admin = intf.get("admin_st", "")
            oper = intf.get("oper_st", "")
            crc = intf.get("crc", "")
            endpoints = intf.get("endpoints", [])

            if not endpoints:
                ws.append([if_name, desc, ip_addr, speed, port_vlan, admin, oper, crc, "", "", "", ""])
                current_row += 1
            else:
                start_row = current_row
                for ep in endpoints:
                    mac = ep.get("mac_address", "") or ep.get("destination_address", "")
                    ep_ip = ep.get("ip", "")
                    vlan = ep.get("vlan", "")
                    vlan_name = ep.get("vlan_name", "")
                    flags = ep.get("flags", "")

                    ws.append(
                        [
                            if_name,
                            desc,
                            ip_addr,
                            speed,
                            port_vlan,
                            admin,
                            oper,
                            crc,
                            f"{flags} {to_standard_mac(mac)}",
                            ep_ip,
                            vlan,
                            vlan_name,
                        ]
                    )
                    current_row += 1

                end_row = current_row - 1

                if end_row > start_row:
                    for col in range(1, 9):
                        ws.merge_cells(
                            start_row=start_row,
                            start_column=col,
                            end_row=end_row,
                            end_column=col,
                        )
                        cell = ws.cell(row=start_row, column=col)
                        cell.alignment = Alignment(vertical="center", horizontal="left")

        for col in ws.columns:
            max_length = 0
            column_letter = get_column_letter(col[0].column)

            for cell in col:
                try:
                    if cell.value and len(str(cell.value)) > max_length:
                        max_length = len(str(cell.value))
                except Exception:
                    pass

            adjusted_width = max_length + 2
            ws.column_dimensions[column_letter].width = adjusted_width

    wb.save(str(output_path))
