"""Read-only directory of branch and head-office devices, with branch switch discovery."""

import json
import re
from datetime import datetime

from openpyxl import Workbook

import audit

INVENTORY = "show inventory"
ARP = "show ip arp"
CDP = "show cdp neighbors detail"
ALLOWED = {INVENTORY, ARP, CDP, audit.CLOCK}
DEVICES = [
    "Site",
    "Group",
    "Role",
    "Hostname",
    "IP",
    "Model",
    "Serial number",
    "Status",
    "Login",
    "Found through",
    "Last seen",
    "Device clock",
]
SITES = ["Site", "Group", "Routers", "Switches", "Other devices", "Not readable"]


def chassis(text):
    """[(model, serial)] with one entry for each stack member."""
    items = re.findall(
        r'NAME:\s*"([^"]*)".*?\n\s*PID:\s*([^,\s]*)\s*,.*?SN:[ \t]*(\S*)', text, re.S
    )
    named = [
        (pid, serial)
        for name, pid, serial in items
        if pid
        and re.fullmatch(r"\d+|switch\s*\d+|stack|.*\bchassis\b.*", name.strip(), re.I)
    ]
    return named or [(pid, serial) for _, pid, serial in items if pid][:1]


def subnet(ip):
    return ip.rsplit(".", 1)[0]


def arp_hosts(text, prefix, hosts):
    """Answering addresses beside the router whose last octet is in the switch range."""
    return [
        ip
        for ip, age in re.findall(
            rf"^Internet\s+({audit.IP})\s+(\d+)\s+\S*\.", text, re.M
        )
        if subnet(ip) == prefix and int(ip.rsplit(".", 1)[1]) in hosts
    ]


def cdp_switches(text):
    """{address: name} for neighbors that report the switch capability."""
    found = {}
    for block in re.split(r"^-{5,}\s*$", text, flags=re.M):
        name = re.search(r"^Device ID:\s*(\S+)", block, re.M)
        capabilities = re.search(r"Capabilities:(.*)", block)
        address = re.search(rf"IP(?:v4)? address:\s*({audit.IP})", block, re.I)
        if name and address and capabilities and "Switch" in capabilities[1]:
            found[address[1]] = name[1].split(".")[0].split("(")[0]
    return found


def site_name(hostname):
    """Branch name from a hostname: RT_EAST_1 and RT_EAST_2 are the same branch."""
    name = re.sub(r"^(?:RT|RTR|R|SW\d*)[_-]", "", hostname, flags=re.I)
    return re.sub(r"[_-]\d$", "", name).replace("_", " ").strip() or hostname


def name_site(device, known):
    """Name a branch after its router when the list has only an address."""
    if device.get("label") or device["site"] != device["ip"]:
        return
    if device["hostname"] != device["ip"]:
        device["label"] = site_name(device["hostname"])
    elif device["ip"] in known:
        device["label"] = known[device["ip"]]["Site"]


def switches_behind(session, device, hosts):
    """{address: (name, source)} in the subnet of a router."""
    prefix = subnet(device["ip"])
    found = {
        ip: (name, "CDP")
        for ip, name in cdp_switches(session.show(CDP) or "").items()
        if subnet(ip) == prefix
    }
    for ip in arp_hosts(session.show(ARP) or "", prefix, hosts):
        found.setdefault(ip, ("", "ARP"))
    found.pop(device["ip"], None)
    return found


def with_switches(config, map_devices):
    """The listed devices, each followed by the switches found behind it."""
    group, devices = next(iter(config["devices"].items()))
    hosts = set(config["options"].get("hosts", []))

    def search(device):
        connection, _ = audit.connect(device)
        if not connection:
            return {}
        try:
            return switches_behind(audit.Session(connection, ALLOWED), device, hosts)
        finally:
            connection.disconnect()

    taken, result = {d["ip"] for d in devices}, []
    for device, found in map_devices(devices, config["workers"][group], search):
        result.append(device)
        for ip in found or {}:
            if ip not in taken:
                taken.add(ip)
                result.append({**device, "ip": ip, "hostname": ip})
    return {group: result}


def read_device(device, hosts=None):
    """(access, details). `hosts` also searches for switches from a router."""
    connection, access = audit.connect(device)
    if not connection:
        return access, {}
    try:
        session = audit.Session(connection, ALLOWED)
        # Branch names come from the inventory, so a prompt is only a hostname.
        found = {"hostname": connection.find_prompt().strip().rstrip("#>")}
        found["chassis"] = chassis(session.show(INVENTORY) or "")
        if hosts is not None:
            found["switches"] = switches_behind(session, device, hosts)
        found["clock"] = session.clock
        return "OK", found
    except Exception:
        return "Session interrupted", {}
    finally:
        connection.disconnect()


def row(device, group, role, access, found, through, now):
    parts = found.get("chassis", [])
    return {
        "Site": device.get("label") or device["site"],
        "Group": group,
        "Role": role,
        "Hostname": found.get("hostname") or device["hostname"],
        "IP": device["ip"],
        "Model": ", ".join(dict.fromkeys(pid for pid, _ in parts)),
        "Serial number": ", ".join(serial for _, serial in parts),
        "Status": access,
        "Login": audit.method(device) if access == "OK" else "",
        "Found through": through,
        "Last seen": now if access == "OK" else "",
        "Device clock": found.get("clock", ""),
    }


def run(config, out, result, map_devices, record):
    hosts = set(config.get("options", {}).get("hosts", []))
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    saved = out.parent / "latest.json"
    try:
        known = json.loads(saved.read_text(encoding="utf8"))
    except (OSError, ValueError):
        known = {}
    rows, switches, unread_routers = {}, {}, set()

    routers = config["devices"].get("Routers", [])
    listed = {d["ip"] for group in config["devices"].values() for d in group}
    for device, outcome in map_devices(
        routers, config["workers"]["Routers"], lambda d: read_device(d, hosts)
    ):
        access, found = outcome or ("Session interrupted", {})
        name_site(device, known)
        record(result, "Routers", device, access == "OK")
        rows[device["ip"]] = row(
            device, "Branch", "Router", access, found, "Inventory", now
        )
        if access != "OK":
            unread_routers.add(device["ip"])
        for ip, (name, how) in found.get("switches", {}).items():
            if ip not in listed:
                # The branch account of the router also signs in to its switches.
                switches.setdefault(
                    ip,
                    {
                        **device,
                        "ip": ip,
                        "hostname": name or ip,
                        "through": f"{how} on {device['ip']}",
                    },
                )

    if switches:
        for device, outcome in map_devices(
            list(switches.values()), config["workers"]["Routers"], read_device
        ):
            access, found = outcome or ("Session interrupted", {})
            record(result, "Switches", device, access == "OK")
            rows[device["ip"]] = row(
                device, "Branch", "Switch", access, found, device["through"], now
            )

    offices = config["devices"].get("Head office", [])
    if offices:
        for device, outcome in map_devices(
            offices, config["workers"]["Head office"], read_device
        ):
            access, found = outcome or ("Session interrupted", {})
            name_site(device, known)
            record(result, "Head office", device, access == "OK")
            rows[device["ip"]] = row(
                device, "Head office", "Device", access, found, "Inventory", now
            )

    added = sum(ip not in known for ip in rows) if known else 0
    missing = 0
    for ip, old in known.items():
        current = rows.get(ip)
        if current and current["Status"] != "OK":
            # Keep the last known identity while a device cannot be read.
            for key in ("Model", "Serial number", "Last seen"):
                current[key] = old[key]
            if current["Hostname"] == ip:
                current["Hostname"] = old["Hostname"]
        elif not current and old["Role"] == "Switch":
            parent = old["Found through"].rsplit(" ", 1)[-1]
            if parent in listed:
                status = (
                    "Router not readable" if parent in unread_routers else "Not found"
                )
                rows[ip] = {**old, "Status": status, "Device clock": ""}
                missing += status == "Not found"

    ordered = sorted(
        rows.values(),
        key=lambda r: (r["Group"], r["Site"].casefold(), r["Role"], r["Hostname"]),
    )
    sites = {}
    for r in ordered:
        count = sites.setdefault((r["Site"], r["Group"]), [0, 0, 0, 0])
        count[["Router", "Switch", "Device"].index(r["Role"])] += 1
        count[3] += r["Status"] != "OK"
    result["metrics"] = {
        "branches": sum(group == "Branch" for _, group in sites),
        "switches": sum(r["Role"] == "Switch" for r in ordered),
        "new devices": added,
        "not found": missing,
    }
    book = Workbook()
    book.remove(book.active)
    audit.add_sheet(
        book, "Devices", DEVICES, [[r.get(k, "") for k in DEVICES] for r in ordered]
    )
    audit.add_sheet(book, "Sites", SITES, [[*k, *v] for k, v in sites.items()])
    book.save(out / "branches.xlsx")
    temporary = saved.with_suffix(".tmp")
    temporary.write_text(json.dumps(rows), encoding="utf8")
    temporary.replace(saved)
