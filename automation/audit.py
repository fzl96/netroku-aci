"""Read-only audit of IOS / IOS XE branch devices. Raw command output is never saved."""

import ipaddress
import json
import re
import socket
import subprocess
from datetime import datetime

from netmiko import (
    ConnectHandler,
    NetmikoAuthenticationException,
    NetmikoTimeoutException,
)
from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Font

CLOCK = "show clock"
VERSION = "show version"
BOOT = ("show bootvar", "show boot")
AAA = (
    "show running-config | include ^aaa new-model|^aaa group server"
    "|^aaa authentication login|^tacacs|^radius| address ipv4| server"
)
NTP = "show ntp status"
PEERS = "show ntp associations"
TIME = "show running-config | include ^ntp server|^ntp peer|^service timestamps|^clock timezone"
SNMP = "show running-config | include ^snmp-server community"
BGP = "show ip bgp summary"
BGP_CONFIG = "show running-config | section ^router bgp"
ROUTE_MAPS = "show running-config | include ^route-map"
COMMUNITY_LISTS = "show running-config | include ^ip community-list"
INTERFACES = "show running-config | section ^interface"
ALLOWED = {
    CLOCK,
    VERSION,
    *BOOT,
    AAA,
    NTP,
    PEERS,
    TIME,
    SNMP,
    BGP,
    BGP_CONFIG,
    ROUTE_MAPS,
    COMMUNITY_LISTS,
    INTERFACES,
}

IP = r"\d{1,3}(?:\.\d{1,3}){3}"
# Details and received routes of one neighbor. Its address is only known at run time.
NEIGHBOR = re.compile(
    rf"show ip bgp neighbors {IP}(?: received-routes \| include [\w |.\[\]%]+)?"
)
UNREADABLE = "Not readable"
SUMMARY = [
    "Hostname",
    "IP",
    "Access",
    "Findings",
    "Version",
    "Boot check",
    "Running image",
    "Boot variable",
    "Config register",
    "AAA login servers",
    "Other AAA servers",
    "NTP",
    "NTP source",
    "NTP detail",
    "NTP configured",
    "Log timestamps",
    "Debug timestamps",
    "Time zone",
    "SNMP RO",
    "SNMP RW",
    "SNMP without ACL",
    "BGP established",
    "BGP community lists",
    "Missing AAA servers",
    "Missing NTP servers",
    "Expected SNMP found",
    "Missing BGP prefixes",
    "VLAN address",
    "Device clock",
]
NEIGHBORS = [
    "Hostname",
    "IP",
    "Neighbor",
    "Local AS",
    "Remote AS",
    "State",
    "Prefixes received",
    "Route map in",
    "Route map out",
    "Description",
    "Expected prefixes",
    "Attention",
]


# Values compared with the previous readable audit of the same address.
TRACKED = [
    "Version",
    "Boot check",
    "Config register",
    "AAA login servers",
    "NTP",
    "NTP configured",
    "Log timestamps",
    "Debug timestamps",
    "Time zone",
    "SNMP RO",
    "SNMP RW",
    "SNMP without ACL",
    "Expected SNMP found",
    "Missing BGP prefixes",
    "VLAN address",
]
CHANGES = ["Hostname", "IP", "Change", "Item", "Before", "After", "Compared with"]


class Session:
    """Allowlisted show commands. Each one is followed by `show clock`."""

    def __init__(self, connection, allowed=ALLOWED, clock=CLOCK):
        self.connection = connection
        self.allowed = allowed
        self.clock_command = clock
        self.clock = ""
        self.unsupported = False

    def show(self, command):
        """Command output, or None when the device rejects it."""
        if command not in self.allowed and not NEIGHBOR.fullmatch(command):
            raise ValueError("Command is outside the read-only allowlist.")
        text = self.connection.send_command(command, read_timeout=90)
        clock = self.connection.send_command(self.clock_command, read_timeout=30)
        # AireOS controllers answer `show time` with "Time......... <date>".
        found = re.search(
            r"^(?:Time\.+)?\s*([*.]?.*\d{1,2}:\d{2}:\d{2}.*)$", clock, re.M
        )
        self.clock = found[1].strip() if found else self.clock
        rejected = re.search(
            r"^\s*%.*(?:invalid|incomplete|ambiguous|unrecognized|unknown command|authoriz)"
            r"|^(?:command )?authorization failed|^permission denied|^incorrect usage",
            text,
            re.I | re.M,
        )
        # The device lacks the command, as opposed to refusing it to this account.
        self.unsupported = bool(
            re.search(
                r"^\s*%.*(?:invalid input|incomplete|ambiguous|unrecognized|unknown command)",
                text,
                re.I | re.M,
            )
        )
        return None if rejected else text


def version(text):
    match = re.search(
        r"^Cisco IOS XE Software, Version\s+(\S+)", text, re.M
    ) or re.search(r"^(?:Cisco )?IOS.*?Version\s+([^\s,]+)", text, re.M)
    image = re.search(r'^System image file is "([^"]+)"', text, re.M)
    return match[1] if match else "", image[1] if image else ""


def boot(text):
    """Boot variable for the next reload. Empty when unset, None when unrecognized."""
    current, following, section = [], [], None
    for line in text.splitlines():
        if re.search(r"boot variables? on next reload", line, re.I):
            section = following
        elif re.search(r"^\s*BOOT variable (?:does not exist|is not set)", line, re.I):
            current.append("")
        match = re.match(r"^\s*BOOT\s+(?:variable\s*=|path-list\s*:)(.*)$", line, re.I)
        if match:
            value = match[1].strip().strip('"').rstrip(";").strip()
            if value.lower() in ("(not set)", "not set", "none"):
                value = ""
            (current if section is None else section).append(value)
    values = following or current
    return " | ".join(dict.fromkeys(filter(None, values))) if values else None


def boot_check(value, image):
    if value is None:
        return UNREADABLE
    if not value:
        return "Not set"

    def name(path):
        return re.split(r"[:/]", path)[-1].lower()

    if not image:
        return UNREADABLE
    first = [re.split(r"[;,\s]", v)[0] for v in value.split(" | ")]
    return "Match" if all(name(v) == name(image) for v in first) else "Different"


def login_servers(text):
    """Server addresses used by `aaa authentication login`. Shared keys are ignored."""
    named, groups, default = {}, {}, {"tacacs+": [], "radius": []}
    login, enabled, block = [], False, None
    for raw in text.splitlines():
        line = raw.strip()
        if raw[:1].strip():
            block = None
            enabled |= line == "aaa new-model"
            if line.startswith("aaa authentication login "):
                login.append(line)
            elif match := re.match(r"aaa group server \S+ (\S+)", line):
                block = groups.setdefault(match[1], [])
            elif match := re.match(r"(tacacs|radius) server (\S+)", line):
                block = (
                    default["tacacs+" if match[1] == "tacacs" else "radius"],
                    match[2],
                )
            elif match := re.match(rf"(tacacs|radius)-server host ({IP})", line):
                default["tacacs+" if match[1] == "tacacs" else "radius"].append(
                    match[2]
                )
        elif isinstance(block, tuple):
            if match := re.match(rf"address ipv4 ({IP})", line):
                block[0].append(match[1])
                named[block[1]] = match[1]
        elif block is not None:
            if match := re.match(rf"server(?:-private)? ({IP})", line):
                block.append(match[1])
            elif match := re.match(r"server name (\S+)", line):
                block.append("@" + match[1])
    used = []
    for line in login if enabled else []:
        for group in re.findall(r"\bgroup (\S+)", line):
            for item in default.get(group) or groups.get(group, []):
                used.append(named.get(item[1:], "") if item.startswith("@") else item)
    return list(dict.fromkeys(filter(None, used)))


def ntp(status, associations):
    """(state, source, stratum, reach and offset of the selected peer)."""
    # Address, reference, stratum, when, poll, reach, delay, offset.
    row = r"^\s*\*[~#+]?\s*(\S+)\s+(\S+)\s+(\d+)\s+\S+\s+\S+\s+([0-7]+)\s+\S+\s+(\S+)"
    selected = re.search(row, associations or "", re.M)
    detail = ""
    if selected:
        detail = f"Stratum {selected[3]}, reach {selected[4]}, offset {selected[5]} ms"
    if re.search(r"clock is synchronized", status or "", re.I) or (
        selected and not re.search(r"unsynchronized|ntp is not", status or "", re.I)
    ):
        reference = re.search(r"reference is ([^,\s]+)", status or "", re.I)
        source = selected or reference
        name = source[1].rstrip(".") if source else ""
        own = name.startswith("127.127.") or "LOCL" in (
            selected[2] if selected else name
        )
        return "Local clock" if own else "Synchronized", name, detail
    if re.search(r"clock is unsynchronized", status or "", re.I):
        if selected:
            return "Conflict", selected[1], detail
        return "Not synchronized", "", ""
    if re.search(r"ntp is not (?:enabled|running)", status or "", re.I):
        return "Not enabled", "", ""
    return UNREADABLE, "", ""


def communities(text):
    """Counts only. Community strings are credentials and must not reach a report."""
    counts = {"RO": 0, "RW": 0, "open": 0, "names": set()}
    for line in text.splitlines():
        match = re.match(r"^snmp-server community (\S+)(.*)$", line.strip())
        if not match:
            continue
        words = re.sub(r"^\s+view \S+", "", match[2]).split()
        mode = "RW" if words and words[0].upper() == "RW" else "RO"
        counts[mode] += 1
        counts["names"].add(match[1])
        counts["open"] += not [w for w in words if w.upper() not in ("RO", "RW")]
    return counts


def bgp(summary, config):
    if re.search(r"bgp (?:is )?not active", summary, re.I):
        return []
    header = re.search(r"^Neighbor\s+V\s+AS\s.*State/PfxRcd\s*$", summary, re.M)
    if not header:
        return [] if not summary.strip() else None
    peers, family = {}, ""
    for raw in (config or "").splitlines():
        line = raw.strip()
        if line.startswith("address-family "):
            family = line.removeprefix("address-family ")
        elif line.startswith("exit-address-family"):
            family = ""
        elif family in ("", "ipv4", "ipv4 unicast"):
            if match := re.match(r"neighbor (\S+) route-map (\S+) (in|out)$", line):
                peers.setdefault(match[1], {})[match[3]] = match[2]
            elif match := re.match(
                r"neighbor (\S+) (description|peer-group) (.+)$", line
            ):
                peers.setdefault(match[1], {})[match[2]] = match[3]
    rows = []
    local = re.search(r"local AS number (\S+)", summary)
    for line in summary[header.end() :].splitlines():
        words = line.lstrip("* ").split()
        if len(words) < 10 or not re.fullmatch(IP, words[0]):
            continue
        state = " ".join(words[9:])
        own = peers.get(words[0], {})
        policy = {**peers.get(own.get("peer-group"), {}), **own}
        # An unreadable config must not look like a missing route map.
        empty = UNREADABLE if config is None else ""
        rows.append(
            [
                words[0],
                local[1] if local else "",
                words[2],
                "Established" if state.isdigit() else state,
                int(state) if state.isdigit() else "",
                *(policy.get(k, empty) for k in ("in", "out", "description")),
            ]
        )
    return rows


def live_policy(text):
    """Route maps in use for IPv4 unicast, including those inherited from a template."""
    block = re.search(
        r"^ *For address family: IPv4 Unicast *$(.*?)(?=^ *For address family:|\Z)",
        text,
        re.M | re.S | re.I,
    )
    found = {}
    for key, word in (("in", "incoming"), ("out", "outgoing")):
        match = block and re.search(
            rf"Route map for {word} advertisements is (\S+)", block[1], re.I
        )
        found[key] = match[1] if match else ""
    return found


def received(show, neighbor, networks):
    """Networks this neighbor sends. None without a readable table."""
    words = "|".join(n.replace(".", "[.]") for n in networks)
    text = show(
        f"show ip bgp neighbors {neighbor} received-routes | include "
        f"Network|Total number of prefixes|{words}|%|not enabled"
    )
    if text is None or not re.search(
        r"^\s*Network\s+Next Hop|Total number of prefixes 0", text, re.M
    ):
        return None
    header = re.search(r"^(\s*Network\s+)Next Hop", text, re.M)
    width = len(header[1].split("\n")[-1]) if header else 0
    # Only the first column counts. The same address can also be a next hop.
    column = " ".join(line[:width] for line in text.splitlines())
    return [
        n for n in networks if re.search(rf"(?<![\d.]){re.escape(n)}(?![\d.])", column)
    ]


def check_neighbors(show, rows, config, expected, unread):
    """Complete the neighbor rows and return (findings, community lists, missing)."""
    findings, missing, lists = [], [], ""
    networks = [
        str(ipaddress.IPv4Network(p).network_address)
        for p in expected.get("prefixes", [])
    ]
    wanted = {5: expected.get("route_in"), 6: expected.get("route_out")}
    names = None
    if any(wanted.values()):
        text = show(ROUTE_MAPS)
        if text is not None:
            names = set(re.findall(r"^route-map (\S+)", text, re.M))
    for row in rows:
        notes, found = [], ""
        if row[3] == "Established":
            if "" in (row[5], row[6]) and config is not None:
                live = live_policy(show("show ip bgp neighbors " + row[0]) or "")
                row[5], row[6] = row[5] or live["in"], row[6] or live["out"]
            for index, name in wanted.items():
                if not name or row[index] in (name[0], UNREADABLE):
                    continue
                way = "in" if index == 5 else "out"
                note = f"Route map {way} is not {name[0]}"
                if names is not None and name[0] not in names:
                    note += ", which does not exist on the router"
                notes.append(note)
                findings.append(f"BGP route map {way} is not {name[0]}")
            if networks:
                sent = received(show, row[0], networks)
                if sent is None:
                    found = UNREADABLE
                    unread.append("BGP received routes")
                else:
                    lost = [n for n in networks if n not in sent]
                    found = f"{len(sent)}/{len(networks)}"
                    if lost:
                        notes.append("Not received: " + ", ".join(lost))
                        missing += lost
        else:
            notes.append("Not established")
        row += [found, "; ".join(notes) or "None"]
    if missing:
        findings.append("BGP prefix missing")
    if expected.get("lists"):
        text = show(COMMUNITY_LISTS)
        if text is None:
            lists = UNREADABLE
            unread.append("BGP community lists")
        else:
            found = set(
                re.findall(
                    r"^ip community-list (?:standard |expanded )?(\S+)", text, re.M
                )
            )
            count = expected["lists"][0]
            lists = f"{len(found)}/{count}"
            if len(found) != count:
                findings.append(f"BGP community lists are not {count}")
    return list(dict.fromkeys(findings)), lists, list(dict.fromkeys(missing))


def vlan_addresses(text, vlan):
    """[(interface, primary address, shutdown)] for an SVI, BDI or dot1Q interface."""
    found = []
    for block in re.split(r"^(?=interface )", text, flags=re.M):
        name = re.match(r"interface (\S+)", block)
        if not name:
            continue
        tag = re.search(r"^ encapsulation dot1q (\d+)", block, re.M | re.I)
        svi = re.fullmatch(r"(?:vlan|bdi)(\d+)", name[1], re.I)
        if (svi or tag or [0, ""])[1] == str(vlan):
            address = re.search(rf"^ ip address ({IP}) {IP}\s*$", block, re.M)
            down = bool(re.search(r"^ shutdown\s*$", block, re.M))
            found.append((name[1], address[1] if address else "", down))
    return found


def inspect(show, expected=None):
    """(summary values without hostname, IP and access; neighbor rows)."""
    expected = expected or {}
    findings, unread = [], []

    def read(label, *commands):
        for command in commands:
            text = show(command)
            if text is not None:
                return text
        unread.append(label)

    text = read("version", VERSION) or ""
    release, image = version(text)
    register = re.search(r"^\s*Configuration register is (.+?)\s*$", text, re.M)
    boot_value = None
    for command in BOOT:
        text = show(command)
        boot_value = boot(text) if text is not None else None
        if boot_value is not None:
            break
    boot_state = boot_check(boot_value, image)
    if boot_state in ("Different", "Not set"):
        findings.append(f"Boot variable {boot_state.lower()}")

    text = read("AAA", AAA)
    servers = login_servers(text) if text is not None else None
    missing_aaa = [
        ip
        for ip in expected.get("aaa", [])
        if servers is not None and ip not in servers
    ]
    others = [ip for ip in servers or [] if ip not in expected.get("aaa", [])]
    if missing_aaa:
        findings.append("AAA server missing")
    if servers == []:
        findings.append("Login does not use an AAA server")

    state, source, detail = ntp(show(NTP), show(PEERS))
    if state in ("Not synchronized", "Not enabled"):
        findings.append(f"NTP {state.lower()}")
    elif state == "Conflict":
        findings.append("NTP status contradicts its peers")
    elif state == "Local clock":
        findings.append("NTP follows its own clock")
    text = read("NTP configuration", TIME)
    configured = re.findall(rf"^ntp (?:server|peer) .*?({IP})", text or "", re.M)
    stamps = dict(
        re.findall(r"^service timestamps (log|debug) (.+)$", text or "", re.M)
    )
    local = {kind: "localtime" in stamps.get(kind, "") for kind in ("log", "debug")}
    zone = re.search(r"^clock timezone (.+?)\s*$", text or "", re.M)
    missing_ntp = [
        ip
        for ip in expected.get("ntp", [])
        if text is not None and ip not in configured
    ]
    if missing_ntp:
        findings.append("NTP server missing")
    if text is not None:
        for kind in local:
            if not local[kind]:
                findings.append(f"{kind.title()} timestamps are not local time")
        if any(local.values()) and not zone:
            findings.append("No time zone is set, so local time is UTC")

    text = read("SNMP", SNMP)
    snmp = communities(text) if text is not None else None
    wanted = expected.get("snmp", [])
    # Communities are secrets, so a missing one is reported by its place in the list.
    absent = [i for i, n in enumerate(wanted, 1) if snmp and n not in snmp["names"]]
    present = len(wanted) - len(absent) if snmp else 0
    if snmp and present < len(wanted):
        findings.append("Expected SNMP community missing")
    if snmp and snmp["RW"]:
        findings.append("SNMP write community")
    if snmp and snmp["open"]:
        findings.append("SNMP community without ACL")

    routing = show(BGP)
    # Switches without BGP do not need the second command.
    neighbors = bgp(routing, None) if routing else []
    config = show(BGP_CONFIG) if neighbors else None
    if neighbors:
        neighbors = bgp(routing, config)
    if neighbors is None:
        unread.append("BGP")
        neighbors = []
    established = sum(row[3] == "Established" for row in neighbors)
    if established < len(neighbors):
        findings.append("BGP neighbor down")
    lists, missing_prefixes = "", []
    if neighbors:
        found, lists, missing_prefixes = check_neighbors(
            show, neighbors, config, expected, unread
        )
        findings += found

    addresses = []
    if expected.get("vlan"):
        vlan, host = expected["vlan"][0], expected.get("host")
        text = read("VLAN", INTERFACES)
        if text is not None and not re.search(r"^interface ", text, re.M):
            unread.append("VLAN")
        elif text is not None:
            addresses = vlan_addresses(text, vlan)
            if not addresses:
                findings.append(f"No VLAN {vlan} interface")
            elif host and not any(ip.endswith(f".{host[0]}") for _, ip, _ in addresses):
                findings.append(f"VLAN {vlan} address does not end in .{host[0]}")

    if not release:
        unread.append("version")
    if state == UNREADABLE:
        unread.append("NTP")
    if boot_state == UNREADABLE:
        unread.append("boot variable")
    if unread:
        findings.append("Not readable: " + ", ".join(dict.fromkeys(unread)))
    return [
        "; ".join(findings) or "None",
        release,
        boot_state,
        image,
        boot_value or "",
        register[1] if register else "",
        UNREADABLE if servers is None else ", ".join(servers),
        ", ".join(others) if expected.get("aaa") else "",
        state,
        source,
        detail,
        ", ".join(dict.fromkeys(configured)),
        stamps.get("log", "").strip(),
        stamps.get("debug", "").strip(),
        zone[1] if zone else "",
        *([UNREADABLE] * 3 if snmp is None else (snmp["RO"], snmp["RW"], snmp["open"])),
        # Access switches often reject the command, so this alone is not a finding.
        (
            UNREADABLE
            if routing is None
            else f"{established}/{len(neighbors)}" if neighbors else ""
        ),
        lists,
        ", ".join(missing_aaa),
        ", ".join(missing_ntp),
        (
            f"{present}/{len(wanted)}"
            + (f", missing no. {', '.join(map(str, absent))}" if absent else "")
            if wanted and snmp
            else ""
        ),
        ", ".join(missing_prefixes),
        "; ".join(
            f"{name} {ip or 'no address'}{' (shutdown)' if down else ''}"
            for name, ip, down in addresses
        ),
    ], neighbors


def ping(ip):
    try:
        done = subprocess.run(
            ["ping", "-c", "2", ip], capture_output=True, timeout=5, check=False
        )
        return "OK" if done.returncode == 0 else "No reply"
    except subprocess.TimeoutExpired:
        return "No reply"
    except OSError:
        return "Not available"


def port_open(ip, port=22):
    try:
        with socket.create_connection((ip, port), timeout=3):
            return True
    except OSError:
        return False


def connect(device):
    """(connection, access) with the first saved account that works.

    The method that worked is kept on the device, so later sessions start with it.
    """
    logins = device.get("logins")
    if not logins:
        return open_session(device, device["device_type"], device)
    if known := device.get("login"):
        logins = [known, *(login for login in logins if login != known)]
    ports, answers = {}, []
    steps = device["steps"] = {}
    for login in logins:
        step = method({"login": login})
        telnet = login["method"] == "telnet"
        port = 23 if telnet else 22
        if port not in ports:
            ports[port] = port_open(device["ip"], port)
        if not ports[port]:
            answers.append("Unreachable")
            steps[step] = "Port closed"
            continue
        kind = "cisco_ios_telnet" if telnet else device["device_type"]
        connection, access = open_session(device, kind, login)
        steps[step] = access
        if connection:
            device["login"] = login
            device["username"] = login["username"]
            device["password"] = login["password"]
            try:
                prompt = connection.find_prompt().strip().rstrip("#> ").strip("()")
            except Exception:
                prompt = ""
            if device.get("hostname") == device["ip"] and prompt != "Cisco Controller":
                device["hostname"] = prompt or device["ip"]
            return connection, access
        answers.append(access)
    for access in ("Authentication failed", "Connection failed", "Unreachable"):
        if access in answers:
            return None, access


def method(device):
    """The sign-in that worked, such as `SSH primary`."""
    login = device.get("login")
    if not login:
        return ""
    name = "SSH" if login["method"] == "ssh" else "Telnet"
    return f"{name} {login['account'].lower()}"


def access_text(device, access):
    used = method(device) if access == "OK" else ""
    return f"{access}, {used}" if used else access


def open_session(device, kind, login):
    """Exception text can hold credentials, so only its type is used."""
    params = {
        "device_type": kind,
        "host": device["ip"],
        "username": login["username"],
        "password": login["password"],
        "secret": login["password"],
        "conn_timeout": 30,
        "auth_timeout": 30,
        "banner_timeout": 30,
    }
    try:
        connection = ConnectHandler(**params)
    except NetmikoAuthenticationException:
        return None, "Authentication failed"
    except NetmikoTimeoutException:
        return None, "Unreachable"
    except Exception:
        return None, "Connection failed"
    try:
        connection.enable()
    except Exception:
        # Accounts without enable can still run part of the checks.
        pass
    return connection, "OK"


def audit_device(device, expected=None):
    if device.get("logins"):
        device["ping"] = ping(device["ip"])
    connection, access = connect(device)
    if not connection:
        return access, None, []
    try:
        session = Session(connection, ALLOWED)
        values, neighbors = inspect(session.show, expected)
        return "OK", [*values, session.clock], neighbors
    except Exception:
        return "Session interrupted", None, []
    finally:
        connection.disconnect()


def add_sheet(book, title, header, rows):
    sheet = book.create_sheet(title)
    sheet.append(header)
    for row in rows:
        sheet.append(
            [ILLEGAL_CHARACTERS_RE.sub("", v) if isinstance(v, str) else v for v in row]
        )
        for cell in sheet[sheet.max_row]:
            if cell.data_type == "f":
                cell.data_type = "s"  # Device text is never a formula.
    for cell in sheet[1]:
        cell.font = Font(bold=True)
        cell_width = max(len(str(c.value or "")) for c in sheet[cell.column_letter])
        sheet.column_dimensions[cell.column_letter].width = min(60, cell_width + 2)
    sheet.freeze_panes = "B2"
    sheet.auto_filter.ref = sheet.dimensions


def compare(previous, access, values, neighbors, now):
    """(changes, state to keep). Unreadable values keep the last readable one."""
    state = dict(previous or {"values": {}, "neighbors": {}, "findings": []})
    rows = []
    if previous and previous["access"] != access:
        rows.append(["Changed", "Access", previous["access"], access])
    state["access"] = access
    if values is None:
        return rows, state
    row = dict(zip(SUMMARY[3:], values))
    known = previous and previous["values"]
    current = {k: row[k] for k in TRACKED if row[k] != UNREADABLE}
    peers = {peer[0]: peer[3] for peer in neighbors}
    # A partly read device cannot prove that a finding was resolved.
    complete = "Not readable" not in row["Findings"]
    findings = [
        f
        for f in row["Findings"].split("; ")
        if f != "None" and not f.startswith("Not readable")
    ]
    if known:
        old = previous["findings"]
        rows += [["New finding", f, "", ""] for f in findings if f not in old]
        if complete:
            rows += [["Resolved", f, "", ""] for f in old if f not in findings]
        rows += [
            ["Changed", key, known[key], value]
            for key, value in current.items()
            if key in known and known[key] != value
        ]
        rows += [
            [
                "Changed",
                "BGP neighbor " + ip,
                previous["neighbors"].get(ip, "Absent"),
                s,
            ]
            for ip, s in peers.items()
            if previous["neighbors"].get(ip) != s
        ]
        if row["BGP established"] != UNREADABLE:
            rows += [
                ["Changed", "BGP neighbor " + ip, s, "Absent"]
                for ip, s in previous["neighbors"].items()
                if ip not in peers
            ]
    if row["BGP established"] != UNREADABLE:
        state["neighbors"] = peers
    state["values"] = {**state["values"], **current}
    state["findings"] = (
        findings if complete else list(dict.fromkeys(state["findings"] + findings))
    )
    state["time"] = now
    return rows, state


def run(config, out, result, map_devices, record):
    group, devices = next(iter(config["devices"].items()))
    expected = config.get("options", {})
    summary, peers, changes, latest = [], [], [], {}
    # Kept beside the runs so a device that was unreachable once still has a baseline.
    baseline = out.parent / "latest.json"
    try:
        previous = json.loads(baseline.read_text(encoding="utf8"))
    except (OSError, ValueError):
        previous = {}
    now = datetime.now().strftime("%Y-%m-%d %H:%M")

    def collect(device):
        return audit_device(device, expected)

    metrics = dict.fromkeys(
        ("with findings", "not on NTP", "boot mismatch", "BGP down"), 0
    )
    for device, outcome in map_devices(devices, config["workers"][group], collect):
        access, values, neighbors = outcome or ("Audit failed", None, [])
        label = [device["hostname"], device["ip"]]
        record(result, group, device, values is not None)
        summary.append([*label, access_text(device, access), *(values or [])])
        peers += [[*label, *row] for row in neighbors]
        old = previous.get(device["ip"])
        rows, latest[device["ip"]] = compare(old, access, values, neighbors, now)
        changes += [[*label, *row, old.get("time", "")] for row in rows]
        if values:
            row = dict(zip(SUMMARY[3:], values))
            metrics["with findings"] += row["Findings"] != "None"
            metrics["not on NTP"] += row["NTP"] in ("Not synchronized", "Not enabled")
            metrics["boot mismatch"] += row["Boot check"] == "Different"
            metrics["BGP down"] += sum(peer[3] != "Established" for peer in neighbors)
    metrics["changes"] = len(changes)
    result["metrics"] = metrics
    book = Workbook()
    book.remove(book.active)
    add_sheet(book, "Summary", SUMMARY, summary)
    methods = [method({"login": login}) for login in devices[0].get("logins", [])]
    if methods:
        rows = [
            [d["hostname"], d["ip"], d.get("ping", "")]
            + [d.get("steps", {}).get(m, "Not needed") for m in methods]
            for d in devices
        ]
        add_sheet(book, "Access", ["Hostname", "IP", "Ping", *methods], rows)
    if peers:
        add_sheet(book, "BGP neighbors", NEIGHBORS, peers)
    if changes:
        add_sheet(book, "Changes", CHANGES, changes)
    book.save(out / "branch-audit.xlsx")
    temporary = baseline.with_suffix(".tmp")
    temporary.write_text(json.dumps(latest), encoding="utf8")
    temporary.replace(baseline)
