import os
import re
from netmiko.base_connection import BaseConnection
from typing import List, Any, Dict, cast

from netroku_cli.lib.utils import resolve_path

# Point Netmiko TextFSM to the bundled templates
os.environ["NET_TEXTFSM"] = str(resolve_path("ntc_templates"))


def parse_vrfs(output_text):
    vrfs = []
    header_keywords = [
        "Name",
        "VRF-Name",
        "VRF-ID",
        "DefaultProtocols",
        "State",
        "Reason",
    ]

    for line in output_text.splitlines():
        stripped_line = line.strip()
        if not stripped_line:
            continue
        if stripped_line.endswith("#") or "show vrf" in line:
            continue
        leading_spaces = len(line) - len(line.lstrip())
        if leading_spaces > 10:
            continue
        first_word = stripped_line.split()[0]
        if first_word in header_keywords:
            continue
        vrfs.append(first_word)
    return vrfs


def show_version(conn: BaseConnection, device_type: str):
    data = {}
    try:
        show_ver = conn.send_command("show version", use_textfsm=True)
        if isinstance(show_ver, str) or isinstance(show_ver, dict):
            # Try to parse manually if TextFSM fails or returns unexpected format
            return {}
        if not show_ver:
            return {}
        first = show_ver[0]
        hostname = first.get("hostname", "")
        uptime = first.get("uptime", "")
        version = first.get("version", "") or first.get("os", "")
        data = {
            "hostname": hostname,
            "uptime": uptime,
            "version": version,
        }
        return data
    except Exception:
        return {}


def show_resources(conn: BaseConnection, device_type: str):
    try:
        cpu_util = "0%"
        mem_util = "0%"
        storage_util = "0%"

        if "nxos" not in device_type:
            proc_cpu = conn.send_command("show proc cpu")
            proc_mem = conn.send_command("show proc mem sort")
            sh_dir_output = conn.send_command("dir | sec free")

            r_cpu = re.search(r"\s+five minutes:\s(\d+)%", str(proc_cpu))
            if r_cpu:
                cpu_util = f"{r_cpu.group(1)}%"

            r_mem = re.search(
                r"Processor Pool Total:\s+(\d+)\s+Used:\s+(\d+)", str(proc_mem)
            )
            if r_mem:
                total_ram = int(r_mem.group(1))
                used_ram = int(r_mem.group(2))
                if total_ram > 0:
                    mem_perc = (used_ram / total_ram) * 100
                    mem_util = f"{mem_perc:.2f}%"

            r_dir = re.search(
                r"(\d+)\s+bytes\s+total\s+\((\d+)\s+bytes\s+free\)",
                str(sh_dir_output),
            )
            if r_dir:
                total_storage_bytes = int(r_dir.group(1))
                free_storage_bytes = int(r_dir.group(2))
                if total_storage_bytes > 0:
                    used_storage_bytes = total_storage_bytes - free_storage_bytes
                    storage_perc = (used_storage_bytes / total_storage_bytes) * 100
                    storage_util = f"{storage_perc:.2f}%"

            return {
                "cpu_utilization": cpu_util,
                "memory_utilization": mem_util,
                "storage_utilization": storage_util,
            }

        # NXOS
        system_resources = str(conn.send_command("show system resources"))
        dir_output = str(conn.send_command("dir | in bytes"))

        r_cpu = re.search(
            r"CPU\s+states\s+:\s+([\d.]+)%\s+user,\s+([\d.]+)%\s+kernel",
            system_resources,
        )
        if r_cpu:
            cpu_util = f"{float(r_cpu.group(1)) + float(r_cpu.group(2)):.2f}%"

        r_mem = re.search(
            r"Memory usage:\s+(\d+)K\s+total,\s+(\d+)K\sused", system_resources
        )
        if r_mem:
            total_mem = int(r_mem.group(1))
            used_mem = int(r_mem.group(2))
            if total_mem > 0:
                mem_util = f"{(used_mem / total_mem) * 100:.2f}%"

        r_used = re.search(r"(\d+)\s+bytes\s+used", dir_output)
        r_total = re.search(r"(\d+)\s+bytes\s+total", dir_output)
        used_storage = int(r_used.group(1)) if r_used else 0
        total_storage = int(r_total.group(1)) if r_total else 0
        if total_storage > 0:
            storage_perc = (used_storage / total_storage) * 100
            storage_util = f"{storage_perc:.2f}%"

        return {
            "cpu_utilization": cpu_util,
            "memory_utilization": mem_util,
            "storage_utilization": storage_util,
        }
    except Exception:
        return {}


def show_interface(conn: BaseConnection) -> List[Dict[str, Any]]:
    try:
        raw = conn.send_command(
            "show interface", use_textfsm=True, read_timeout=300, delay_factor=4
        )
        show_interfaces = cast(List[Dict[str, Any]], raw)
        if not isinstance(show_interfaces, list):
            return []

        for item in show_interfaces:
            if not item.get("protocol_status"):
                item["protocol_status"] = item.get("admin_state", "")

        fields = [
            "interface",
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
        filtered = [
            {key: item.get(key, "") for key in fields} for item in show_interfaces
        ]
        return filtered
    except Exception:
        return []


def show_mac_address_table(conn: BaseConnection) -> List[Dict[str, str]]:
    try:
        raw = conn.send_command("show mac address-table", use_textfsm=True)
        mac_table = cast(List[Dict[str, Any]], raw)
        if not isinstance(mac_table, list):
            return []

        normalized: List[Dict[str, str]] = []
        for item in mac_table:
            if not isinstance(item, dict):
                continue
            entry: Dict[str, str] = {}
            entry["vlan_id"] = str(item.get("vlan_id", ""))
            entry["mac_address"] = (
                str(item.get("mac_address"))
                if item.get("mac_address") is not None
                else str(item.get("destination_address", ""))
            )
            entry["type"] = str(item.get("type", ""))
            ports = item.get("ports") or item.get("destination_port") or ""
            if isinstance(ports, list):
                ports = ",".join(str(p) for p in ports)
            entry["ports"] = str(ports)
            normalized.append(entry)
        return normalized
    except Exception:
        return []


def show_ip_route(conn: BaseConnection, device_type: str):
    try:
        routes = []
        if "nxos" in device_type:
            nxos_routes = conn.send_command("show ip route vrf all", use_textfsm=True)
            if isinstance(nxos_routes, list):
                for item in nxos_routes:
                    routes.append(
                        {
                            "vrf": item.get("vrf", "default"),
                            "protocol": item.get("protocol", ""),
                            "network": item.get("network", ""),
                            "prefix_length": item.get("prefix_length", ""),
                            "nexthop_ip": item.get("nexthop_ip", ""),
                            "nexthop_if": item.get("nexthop_if", ""),
                        }
                    )
            return routes

        default_routes = conn.send_command("show ip route", use_textfsm=True)
        if isinstance(default_routes, list):
            for item in default_routes:
                routes.append(
                    {
                        "vrf": "default",
                        "protocol": item.get("protocol", ""),
                        "network": item.get("network", ""),
                        "prefix_length": item.get("prefix_length", ""),
                        "nexthop_ip": item.get("nexthop_ip", ""),
                        "nexthop_if": item.get("nexthop_if", ""),
                    }
                )

        vrfs_raw = conn.send_command("show vrf", use_textfsm=False)
        vrfs = parse_vrfs(vrfs_raw)
        if isinstance(vrfs, list):
            for vrf_name in vrfs:
                if not vrf_name or vrf_name.lower() == "default":
                    continue
                cmd = f"show ip route vrf {vrf_name}"
                vrf_routes = conn.send_command(cmd, use_textfsm=True)
                if isinstance(vrf_routes, list):
                    for item in vrf_routes:
                        routes.append(
                            {
                                "vrf": vrf_name,
                                "protocol": item.get("protocol", ""),
                                "network": item.get("network", ""),
                                "prefix_length": item.get("prefix_length", ""),
                                "nexthop_ip": item.get("nexthop_ip", ""),
                                "nexthop_if": item.get("nexthop_if", ""),
                            }
                        )
        return routes
    except Exception:
        return []


def show_arp(conn: BaseConnection, device_type: str):
    try:
        arp = []
        if "nxos" in device_type:
            nxos_arp = conn.send_command("show ip arp vrf all", use_textfsm=True)
            if isinstance(nxos_arp, list):
                for item in nxos_arp:
                    arp.append(
                        {
                            "vrf": item.get("vrf", "default"),
                            "ip_address": item.get("ip_address", ""),
                            "mac_address": item.get("mac_address", ""),
                            "interface": item.get("interface", ""),
                        }
                    )
            return arp

        default_arp = conn.send_command("show ip arp", use_textfsm=True)
        if isinstance(default_arp, list):
            for item in default_arp:
                arp.append(
                    {
                        "vrf": item.get("vrf", "default"),
                        "ip_address": item.get("ip_address", ""),
                        "mac_address": item.get("mac_address", ""),
                        "interface": item.get("interface", ""),
                    }
                )

        vrfs_raw = conn.send_command("show vrf", use_textfsm=False)
        vrfs = parse_vrfs(vrfs_raw)
        if isinstance(vrfs, list):
            for vrf_name in vrfs:
                if not vrf_name or vrf_name.lower() == "default":
                    continue
                cmd = f"show ip arp vrf {vrf_name}"
                vrf_arp = conn.send_command(cmd, use_textfsm=True)
                if isinstance(vrf_arp, list):
                    for item in vrf_arp:
                        arp.append(
                            {
                                "vrf": vrf_name,
                                "ip_address": item.get("ip_address", ""),
                                "mac_address": item.get("mac_address", ""),
                                "interface": item.get("interface", ""),
                            }
                        )
        return arp
    except Exception:
        return []


def show_logg(conn: BaseConnection, device_type: str):
    try:
        logg = str(conn.send_command("show logg last 200"))
        logs = []
        for line in logg.splitlines():
            if re.search(r"%[A-Z0-9_]+-[0-5]-[A-Z0-9_]+:", line):
                logs.append(line.strip())
        return logs
    except Exception:
        return []
