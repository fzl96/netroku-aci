import os
import re
from datetime import datetime
from netroku_cli.lib.aci import aci_client
from netroku_cli.lib.utils import write_json_file

def parse_path_from_attr(fabric_path_dn: str):
    if not fabric_path_dn: return "", ""
    m = re.search(r"topology/pod-(?P<pod>\d+)/paths-(?P<node>\d+)/pathep-\[(?P<if>[^\]]+)\]", fabric_path_dn)
    if not m: return "", fabric_path_dn
    return m.group("node"), m.group("if")

def process_endpoints(cookies, apic_ip):
    endpoints = []
    try:
        endpoints_with_ip = aci_client.get_endpoints_with_ip(cookies, apic_ip)
        epgs = aci_client.get_epgs(cookies, apic_ip)
    except Exception: return []

    epg_map = {}
    for epg in epgs:
        attr = epg.get("fvAEPg", {}).get("attributes", {})
        dn, descr = attr.get("dn", ""), attr.get("descr", "")
        if dn: epg_map[dn] = descr

    for ep in endpoints_with_ip:
        cep = ep.get("fvCEp", {})
        attr = cep.get("attributes", {})
        dn, mac, encap = attr.get("dn", ""), attr.get("mac", ""), attr.get("encap", "")
        node, iface = parse_path_from_attr(attr.get("fabricPathDn", ""))
        ips = [ch["fvIp"]["attributes"].get("addr") for ch in cep.get("children", []) if "fvIp" in ch]
        if not ips: ips = [""]
        epg_dn = dn.split("/cep-")[0] if "/cep-" in dn else ""
        epg_descr = epg_map.get(epg_dn, "")
        for ip in ips:
            endpoints.append({"node": node, "interface": iface, "mac": mac, "ip": ip, "vlan": encap, "dn": dn, "epg_descr": epg_descr})
    return endpoints

def take_aci_snapshot(apic_ip, username, password, progress=None, task=None):
    def _advance():
        if progress and task:
            progress.advance(task)

    try:
        cookies, _ = aci_client.login(apic_ip, username, password)
        _advance()
        data = {}
        data["fabric_health"] = aci_client.get_fabric_health(cookies, apic_ip)
        _advance()
        data["faults"] = aci_client.get_faults(cookies, apic_ip)
        _advance()
        data["interfaces"] = aci_client.get_interface_status(cookies, apic_ip)
        _advance()
        data["interface_errors"] = aci_client.get_interface_errors(cookies, apic_ip)
        _advance()
        data["drop_errors"] = aci_client.get_drop_errors(cookies, apic_ip)
        _advance()
        data["output_errors"] = aci_client.get_output_errors(cookies, apic_ip)
        _advance()
        data["crc_errors"] = aci_client.get_crc_errors(cookies, apic_ip)
        _advance()
        data["endpoints"] = process_endpoints(cookies, apic_ip)
        _advance()
        data["urib_routes"] = aci_client.get_urib_routes(cookies, apic_ip)
        _advance()
        data["path_ep"] = aci_client.get_output_path_ep(cookies, apic_ip)
        _advance()
        return data
    except Exception: return {}

def take_all_aci_snapshots(
    devices: dict,
    snapshot_dir: str,
    compress: bool = False,
    progress=None,
    task=None,
):
    os.makedirs(snapshot_dir, exist_ok=True)
    combined = {}
    for name, dev in devices.items():
        data = take_aci_snapshot(
            dev["host"], dev["username"], dev["password"],
            progress=progress, task=task,
        )
        if data: combined[name] = data

    timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    filepath = os.path.join(snapshot_dir, f"aci_snapshot_{timestamp}.json")
    written_path = write_json_file(combined, filepath, compress=compress)
    return str(written_path)
