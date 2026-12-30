"""SD-WAN cutover: check a branch, then move it between the router and the SD-WAN device.

Rollback turns the router's user VLAN interfaces on, then shuts the SD-WAN trunk, and
never saves the configuration. Rollout does the reverse and saves it. Only `shutdown`
and `no shutdown` are ever sent, and only for interfaces in the plan an administrator
reviewed. A branch whose current state differs from that plan is left untouched.

Switches are found from the router, so listing them is optional. A rollback also turns on
other router VLANs that have clients, and the next rollout shuts only those again.
"""

import hashlib
import json
import os
import re
import threading
import time

from openpyxl import Workbook

import audit
import branches as directory

CONFIG = "show running-config"
LINKS = "show interfaces description"
MACS = "show mac address-table dynamic"
CDP = "show cdp neighbors detail"
ARP = "show ip arp"
ALLOWED = {CONFIG, LINKS, MACS, CDP, ARP, audit.CLOCK}
MODES = ("rollback", "rollout")
PHYSICAL = re.compile(
    r"(?:Fast|Gigabit|TenGigabit|TwoGigabit|FiveGigabit|TwentyFiveGig|FortyGigabit"
    r"|HundredGig|App)?\w*Ethernet[\d/]+$|(?:TwentyFiveGigE|HundredGigE|FiftyGigE)[\d/]+$",
    re.I,
)
WAN = re.compile(r"(?<![A-Z])(MPLS|INET|INTERNET|LOOPBACK)(?![A-Z])")
# Words that name an SD-WAN device even when a WAN circuit is named too.
WEAK = {"GATEWAY", "GW"}
LINK_SECONDS = 30
REMEMBER_DAYS = 30
CHECKED = "checked.json"  # The latest check of every branch, beside the runs.
DISCOVERY_ROUNDS = 4  # Switches can hang behind other switches.


def enabled():
    setting = os.getenv("AUTOMATION_CUTOVER", "").strip().lower()
    return setting not in ("off", "disabled", "false", "no", "0")


def key(name):
    """One spelling for full and abbreviated interface names."""
    match = re.match(r"([A-Za-z-]+)\s*([\d/.]+)", name)
    return (match[1][:2] + match[2]).lower() if match else name.lower()


def vlan_list(text):
    found = set()
    for part in re.findall(r"\d+(?:-\d+)?", text):
        first, _, last = part.partition("-")
        found.update(range(int(first), int(last or first) + 1))
    return found


def interfaces(text):
    found = {}
    for block in re.split(r"^(?=interface )", text, flags=re.M):
        name = re.match(r"interface (\S+)", block)
        if not name:
            continue
        # Drop whatever follows the last interface in the configuration.
        block = re.match(r".*(?:\n .*)*", block)[0]

        def value(pattern, default=""):
            match = re.search(rf"^ {pattern}\s*$", block, re.M | re.I)
            return match[1].strip() if match else default

        svi = re.fullmatch(r"(?:vlan|bdi)(\d+)", name[1], re.I)
        tag = value(r"encapsulation dot1q (\d+)(?: .*)?")
        allowed = re.findall(
            r"^ switchport trunk allowed vlan (?:add )?([\d,-]+|none)\s*$", block, re.M
        )
        found[name[1]] = {
            "name": name[1],
            "description": value(r"description (.*)"),
            "shut": bool(re.search(r"^ shutdown\s*$", block, re.M)),
            "vlan": int(svi[1] if svi else tag) if svi or tag else 0,
            "addresses": re.findall(rf"^ ip address ({audit.IP}) ", block, re.M),
            "trunk": bool(re.search(r"^ switchport mode trunk\s*$", block, re.M)),
            "access": int(value(r"switchport access vlan (\d+)", "0")),
            "native": int(value(r"switchport trunk native vlan (\d+)", "0")),
            # None means the default, where a trunk carries every VLAN.
            "allowed": sorted(vlan_list(",".join(allowed))) if allowed else None,
        }
    return found


def links(text):
    """{interface key: up, shut or down} from `show interfaces description`."""
    found = {}
    for name, status, protocol in re.findall(
        r"^(\S+)\s+(admin down|up|down)\s+(up|down)\b", text, re.M
    ):
        found[key(name)] = (
            "shut"
            if status == "admin down"
            else "up" if status == protocol == "up" else "down"
        )
    return found


def macs(text):
    """{interface key: addresses} for dynamic entries."""
    found = {}
    for mac, port in re.findall(
        r"^[ *]*\d+\s+([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\s+dynamic\s+.*?(\S+)\s*$",
        text,
        re.M | re.I,
    ):
        found.setdefault(key(port), set()).add(mac.replace(".", "").lower())
    return found


def clients(text, ports):
    """{VLAN: number of client addresses} on ports that are not trunks."""
    trunks = {key(p["name"]) for p in ports.values() if p["trunk"]}
    found = {}
    for vlan, mac, port in re.findall(
        r"^[ *]*(\d+)\s+([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\s+dynamic\s+.*?(\S+)\s*$",
        text,
        re.M | re.I,
    ):
        # Port channels and the CPU never hold clients directly.
        if re.match(r"(?:Gi|Fa|Te|Tw|Fi|Fo|Hu|Et|Ap)", port, re.I):
            if key(port) not in trunks:
                found.setdefault(int(vlan), set()).add(mac.lower())
    return {vlan: len(addresses) for vlan, addresses in found.items()}


def remembered(port, saved, owners):
    """A trunk found by MAC address earlier. A shut port no longer shows addresses."""
    return (
        port["shut"]
        and saved
        and time.time() - saved["time"] < REMEMBER_DAYS * 86400
        and saved["owner"] in owners
        and all(saved[k] == port[k] for k in ("description", "native", "allowed"))
    )


def find_trunks(ports, addresses, neighbors, options, switches, known):
    """(SD-WAN trunks, reasons a trunk needs a manual check).

    `neighbors` maps interface keys to the CDP address behind them, and `switches` holds
    the addresses that belong to branch switches or routers. `known` holds
    the trunks of this device that were identified by MAC address and is updated here.
    """

    def pattern(keywords):
        words = "|".join(map(re.escape, keywords))
        return re.compile(rf"(?<![A-Z])(?:{words})(?![A-Z])") if words else None

    named = pattern(options["keywords"])
    strong = pattern([word for word in options["keywords"] if word not in WEAK])
    untouchable = {*options["p2p"], *options["protected"]}
    handoff = [
        p["name"]
        for p in ports.values()
        if not p["trunk"] and p["access"] in options["p2p"]
    ]
    # The SD-WAN device behind the handoff port, when exactly one is seen there.
    owners = set()
    for name in handoff:
        seen = {mac[:10] for mac in addresses.get(key(name), set())}
        if len(seen) == 1:
            owners |= seen
    trunks, review, notes = [], [], []
    for port in ports.values():
        if not port["trunk"] or not PHYSICAL.match(port["name"]):
            continue
        text = port["description"].upper()
        behind = addresses.get(key(port["name"]), set())
        by_name = bool(named and named.search(text))
        by_mac = bool(behind) and all(
            mac[:6] in options["ouis"] and mac[:10] in owners for mac in behind
        )
        if by_mac:
            known[port["name"]] = {
                "owner": min(behind)[:10],
                "time": time.time(),
                **{k: port[k] for k in ("description", "native", "allowed")},
            }
        elif not by_name:
            by_mac = remembered(port, known.get(port["name"]), owners)
        if not by_name and not by_mac:
            continue
        neighbor = neighbors.get(key(port["name"]))
        reason = ""
        if neighbor in switches or (neighbor is not None and not by_name):
            reason = "another Cisco device is connected"
        elif port["native"] in untouchable or (
            port["allowed"] is not None and set(port["allowed"]) <= untouchable
        ):
            reason = "it carries only protected or handoff VLANs"
        elif WAN.search(text) and not by_mac:
            # "TRUNK MPLS PALO" is the trunk when the handoff has its own port.
            if handoff and strong and strong.search(text):
                notes.append(
                    f"{port['name']} names a WAN circuit and the SD-WAN device. It is used"
                    f" as the trunk because the handoff is on {', '.join(handoff)}"
                )
            else:
                reason = "its description also names a WAN circuit"
        elif re.search(r"(?<![A-Z])P2P(?![A-Z])", text) and not handoff:
            reason = "it may carry the SD-WAN handoff"
        if reason:
            review.append(f"Trunk {port['name']} needs a manual check: {reason}")
        else:
            trunks.append(port)
    return trunks, review + notes


def blank(device, access):
    return {
        **{k: device[k] for k in ("ip", "role", "hostname")},
        **{k: [] for k in ("vlans", "trunks", "notes", "neighbors")},
        **{k: [] for k in ("others", "addresses", "arp")},
        "clients": {},
        "found": device.get("found", ""),
        "access": access,
        "clock": "",
    }


def read_device(device, options, listed, known, connection=None):
    """Current state of one device. The caller owns a connection it passes in."""
    state = blank(device, "OK")
    own = connection is None
    if own:
        connection, state["access"] = audit.connect(device)
        if not connection:
            return state
    try:
        session = audit.Session(connection, ALLOWED)
        state["hostname"] = connection.find_prompt().strip().rstrip("#>")
        ports = interfaces(session.show(CONFIG) or "")
        status = links(session.show(LINKS) or "")
        if not ports or not status:
            state["access"] = "Configuration not readable"
            return state
        neighbors = {}
        for block in re.split(r"^-{5,}\s*$", session.show(CDP) or "", flags=re.M):
            port = re.search(r"^Interface: ([^,\s]+)", block, re.M)
            address = re.search(rf"IP(?:v4)? address:\s*({audit.IP})", block, re.I)
            if port:
                neighbors[key(port[1])] = address[1] if address else ""
            if address and re.search(r"Capabilities:.*Switch", block):
                state["neighbors"].append(address[1])
        table = session.show(MACS) or ""
        state["clients"] = clients(table, ports)
        state["addresses"] = [a for p in ports.values() for a in p["addresses"]]
        trunks, review = find_trunks(
            ports,
            macs(table),
            neighbors,
            options,
            listed | set(state["neighbors"]),
            known.setdefault(device["ip"], {}),
        )
        state["notes"] = review
        state["trunks"] = [
            {
                "name": t["name"],
                "description": t["description"],
                "native": t["native"],
                "allowed": t["allowed"],
                "state": status.get(key(t["name"]), "shut" if t["shut"] else "down"),
            }
            for t in trunks
        ]
        if device["role"] == "router":
            state["arp"] = directory.arp_hosts(
                session.show(ARP) or "",
                directory.subnet(device["ip"]),
                set(options["hosts"]),
            )
            for port in ports.values():
                if not port["vlan"] or not port["addresses"]:
                    continue
                if port["vlan"] in (*options["protected"], *options["p2p"]):
                    continue
                if device["ip"] in port["addresses"]:
                    state["notes"].append(
                        f"{port['name']} holds the management address and stays unchanged"
                    )
                    continue
                kind = "vlans" if port["vlan"] in options["vlans"] else "others"
                state[kind].append(
                    {
                        "name": port["name"],
                        "vlan": port["vlan"],
                        "state": "shut" if port["shut"] else "on",
                    }
                )
        state["clock"] = session.clock
    except Exception:
        # Library errors can include device output or credentials.
        state["access"] = "Session interrupted"
    finally:
        if own:
            connection.disconnect()
    return state


def discover(members, states, options, taken, first):
    """Devices to read next for one site: {address: how it was found}."""
    routers = [d for d in members if d["role"] == "router"]
    if len(routers) != 1:
        return {}
    prefix = directory.subnet(routers[0]["ip"])
    own = {address for s in states for address in s["addresses"]}
    found = {ip: "CDP" for s in states for ip in s["neighbors"]}
    if first:
        for ip in (ip for s in states for ip in s["arp"]):
            found.setdefault(ip, "ARP")
        readable = any(s["role"] == "router" and s["access"] == "OK" for s in states)
        if readable and not found and len(members) == 1:
            addresses = [f"{prefix}.{host}" for host in options["hosts"]]
            found = {
                ip: "scan" for ip in addresses if ip not in own and audit.port_open(ip)
            }
    return {
        ip: how
        for ip, how in found.items()
        if ip not in taken and ip not in own and directory.subnet(ip) == prefix
    }


def busy_vlans(states, options, memory, now):
    """{VLAN: clients} for other VLANs with enough clients, now or in recent weeks."""
    current = {}
    for state in states:
        for vlan, count in state["clients"].items():
            current[vlan] = current.get(vlan, 0) + count
    peak = memory["peak"]
    for vlan, count in current.items():
        old = peak.get(str(vlan))
        if not old or count >= old[0] or now - old[1] > REMEMBER_DAYS * 86400:
            peak[str(vlan)] = [count, now]
    limit = options["clients"][0] if options["clients"] else None
    fixed = {*options["vlans"], *options["p2p"], *options["protected"]}
    return {
        int(vlan): count
        for vlan, (count, seen) in peak.items()
        if limit is not None
        and count > limit
        and now - seen <= REMEMBER_DAYS * 86400
        and int(vlan) not in fixed
    }


def assess(site, states, listed, busy, memory):
    """One branch with its position, blocking reasons and both plans.

    `busy` maps the other VLANs a rollback turns on to their clients. `memory` holds
    what the last rollback changed.
    """
    blocked, notes = [], []
    routers = [s for s in states if s["role"] == "router"]
    if len(routers) != 1:
        blocked.append("List exactly one router for this site")
    for state in states:
        label = f"{state['hostname']} ({state['ip']})"
        if state["access"] != "OK":
            if state["found"]:
                # The branch is decided on the devices that could be read.
                notes.append(f"{state['ip']} was skipped: {state['access']}")
                continue
            blocked.append(f"{label}: {state['access']}")
        notes += [f"{label}: {note}" for note in state["notes"]]
        for ip in state["neighbors"]:
            if ip in listed:
                continue
            if routers and directory.subnet(ip) == directory.subnet(routers[0]["ip"]):
                notes.append(f"{label}: neighbor switch {ip} was not read")
            else:
                notes.append(
                    f"{label}: neighbor switch {ip} is outside this site's addresses"
                )
    states = [s for s in states if s["access"] == "OK" or not s["found"]]
    vlans = [
        {**v, "ip": s["ip"], "device": s["hostname"]}
        for s in routers
        for v in s["vlans"]
    ]
    others = {
        v["vlan"]: {**v, "ip": s["ip"], "device": s["hostname"]}
        for s in routers
        for v in s["others"]
    }
    opened = {int(vlan) for vlan in memory.get("opened", {})}
    extra = []
    for vlan, port in sorted(others.items()):
        count = busy.get(vlan)
        if port["state"] == "shut" and count is not None:
            extra.append({**port, "reason": f"{count} clients"})
        elif port["state"] == "on" and vlan in opened:
            extra.append({**port, "reason": "turned on by the last rollback"})
        elif port["state"] == "shut":
            notes.append(f"{port['name']} is shut and has too few clients to turn on")
        elif count is not None:
            notes.append(f"{port['name']} has {count} clients, is on and stays on")
    notes += [
        f"VLAN {vlan} has {count} clients but no address on the router"
        for vlan, count in sorted(busy.items())
        if routers and routers[0]["access"] == "OK" and vlan not in others
    ]
    trunks = [
        {**t, "ip": s["ip"], "device": s["hostname"]}
        for s in states
        for t in s["trunks"]
    ]
    up = [t for t in trunks if t["state"] == "up"]
    used = up or [t for t in trunks if t["state"] == "shut"]
    if not up and len(used) > 1:
        # All are shut: the last rollback says which one carried the branch.
        last = [t for t in used if [t["ip"], t["name"]] == memory.get("trunk")]
        used = last or used
    if not vlans:
        blocked.append("No user VLAN interface with an address on the router")
    if not trunks:
        blocked.append("No SD-WAN trunk found")
    elif not used:
        blocked.append("The SD-WAN trunk link is down. Check the cable first")
    elif len(used) > 1:
        blocked.append(
            "More than one possible SD-WAN trunk: "
            + ", ".join(f"{t['device']} {t['name']}" for t in used)
        )
    notes += [
        f"{t['device']} ({t['ip']}): {t['name']} is not in use ({t['state']})"
        for t in trunks
        if t not in used
    ]
    position = "Unknown"
    if vlans and len(used) == 1:
        on = {v["state"] for v in vlans}
        if on == {"shut"} and used[0]["state"] == "up":
            position = "SD-WAN"
        elif on == {"on"} and used[0]["state"] == "shut":
            position = "Router"
        else:
            position = "Mixed"

    def step(item, command):
        found = {k: item[k] for k in ("ip", "device", "name")} | {"command": command}
        return found | ({"reason": item["reason"]} if "reason" in item else {})

    plans = {"rollback": [], "rollout": []}
    if not blocked:
        trunk = used[0]
        plans["rollback"] = [
            step(v, "no shutdown") for v in vlans + extra if v["state"] == "shut"
        ] + [step(trunk, "shutdown") for _ in range(trunk["state"] == "up")]
        plans["rollout"] = [
            step(trunk, "no shutdown") for _ in range(trunk["state"] == "shut")
        ] + [step(v, "shutdown") for v in vlans + extra if v["state"] == "on"]
    # The digest covers everything an execution relies on, not only its steps.
    chosen = [[t["ip"], t["name"]] for t in used]
    # Client counts change all the time, so only the VLANs they select are covered.
    changed = [{k: v[k] for k in v if k != "reason"} for v in extra]
    addresses = sorted(s["ip"] for s in states)
    basis = json.dumps([vlans, changed, trunks, chosen, addresses], sort_keys=True)
    return {
        "site": site,
        "position": position,
        "ready": not blocked,
        "blocked": blocked,
        "notes": notes,
        "devices": [
            {k: s[k] for k in ("ip", "role", "hostname", "access", "clock", "found")}
            for s in states
        ],
        "vlans": vlans + extra,
        "busy": {str(v["vlan"]): busy[v["vlan"]] for v in extra if v["vlan"] in busy},
        "trunks": trunks,
        "plans": plans,
        "digest": hashlib.sha256(basis.encode()).hexdigest()[:16],
    }


def sites(devices):
    found = {}
    for device in devices:
        found.setdefault(device["site"], []).append(device)
    return found


def load(path):
    try:
        return json.loads(path.read_text(encoding="utf8"))
    except (OSError, ValueError):
        return {}


def store(path, data):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data), encoding="utf8")
    temporary.replace(path)


def approve(saved, body):
    """Validate an execution request against the saved check of each branch.

    An older check is fine: every device is read again, and a branch that no longer
    matches its reviewed plan is left untouched.
    """
    if not enabled():
        raise ValueError("Changes are off on this server (AUTOMATION_CUTOVER).")
    mode, chosen = body.get("mode"), body.get("sites")
    if mode not in MODES or not isinstance(chosen, dict) or not chosen:
        raise ValueError("Choose a direction and at least one branch.")
    ready = {
        b["site"]: b["digest"]
        for b in saved.values()
        if b["ready"] and not b.get("recheck") and b["plans"][mode]
    }
    if any(ready.get(site) != digest for site, digest in chosen.items()):
        raise ValueError("A chosen branch is not ready or its plan has changed.")
    if body.get("reviewed") is not True or body.get("confirmation") != (
        f"{mode.upper()} {len(chosen)}"
    ):
        raise ValueError("Review the plan and type the confirmation exactly.")
    checked = {site: saved[site] for site in chosen}
    return {
        "mode": mode,
        "sites": chosen,
        # The execution reads the switches and VLANs of the reviewed check, nothing else.
        "found": {
            site: [
                {"ip": d["ip"], "hostname": d["hostname"], "found": d["found"]}
                for d in b["devices"]
                if d["found"]
            ]
            for site, b in checked.items()
        },
        "busy": {site: b["busy"] for site, b in checked.items()},
        "names": {site: b["name"] for site, b in checked.items()},
    }


def wait_for_link(session, name):
    deadline = time.monotonic() + LINK_SECONDS
    while True:
        if links(session.show(LINKS) or "").get(key(name)) == "up":
            return True
        if time.monotonic() > deadline:
            return False
        time.sleep(3)


def apply(connection, session, steps, mode, trunks):
    """Send one device's steps in order and confirm each one before the next."""
    for step in steps:
        if step["command"] not in ("shutdown", "no shutdown"):
            raise ValueError("Only shutdown and no shutdown are allowed.")
        connection.send_config_set(
            ["interface " + step["name"], step["command"]], read_timeout=60
        )
        session.show(audit.CLOCK)
        port = interfaces(session.show(CONFIG) or "").get(step["name"])
        if not port or port["shut"] != (step["command"] == "shutdown"):
            return f"{step['name']} did not change"
        if step["command"] == "no shutdown" and step["name"] in trunks:
            if not wait_for_link(session, step["name"]):
                return f"{step['name']} is on but its link is not up"
    if mode == "rollout":
        connection.save_config()
        session.show(audit.CLOCK)
    return ""


def remember(branch, mode, memory, now):
    """Keep what a rollback changed, so the next rollout can undo exactly that."""
    opened = dict(memory["opened"])
    trunks = {(t["ip"], t["name"]) for t in branch["trunks"]}
    vlans = {(v["ip"], v["name"]): str(v["vlan"]) for v in branch["vlans"]}
    for step in branch["steps"]:
        where = step["ip"], step["name"]
        if step["status"] in ("Not run", "Not applied"):
            continue
        if where in trunks and mode == "rollback":
            memory["trunk"] = list(where)
        elif where in vlans and "reason" in step:
            if mode == "rollback":
                opened[vlans[where]] = now
            elif step["status"] == "Done":
                opened.pop(vlans[where], None)
    memory["opened"] = opened


def execute_site(site, devices, request, options, listed, known, memory, job):
    """The branch with its steps. Every device is read again before the first change."""
    if job.stopping():
        return {
            **assess(site, [], listed, {}, {}),
            "blocked": [],
            "steps": [],
            "outcome": "Not changed. Stopped on request",
        }
    mode, connections = request["mode"], {}
    busy = {int(vlan): count for vlan, count in request["busy"].get(site, {}).items()}
    branch = {}
    try:
        states = []
        for device in devices:
            connection, access = audit.connect(device)
            if connection:
                connections[device["ip"]] = connection
                states.append(read_device(device, options, listed, known, connection))
            else:
                states.append(blank(device, access))
        branch = assess(site, states, listed, busy, memory)
        steps = [{**s, "status": "Not run"} for s in branch["plans"][mode]]
        branch["steps"] = steps
        if branch["digest"] != request["sites"][site] or not branch["ready"]:
            branch["outcome"] = (
                "Not changed. The branch no longer matches the reviewed check"
            )
            return branch
        trunks = {t["name"] for t in branch["trunks"]}
        groups = []
        for step in steps:
            if not groups or groups[-1][0]["ip"] != step["ip"]:
                groups.append([])
            groups[-1].append(step)
        job.mark(site, "The last change was interrupted. Check this branch again")
        for number, group in enumerate(groups):
            if job.stopping():
                if number:
                    where = groups[number - 1][0]["device"]
                    branch["outcome"] = (
                        f"Stopped on request after {where}. Check the branch now"
                    )
                else:
                    job.mark(site, "")
                    branch["outcome"] = "Not changed. Stopped on request"
                return branch
            connection = connections[group[0]["ip"]]
            session = audit.Session(connection, ALLOWED)
            for step in group:
                step["status"] = "Sent, result unknown"
            try:
                error = apply(connection, session, group, mode, trunks)
            except Exception as exc:
                error = f"Session interrupted ({type(exc).__name__})"
            after = {}
            try:
                after = interfaces(session.show(CONFIG) or "")
            except Exception:
                pass
            for step in group:
                port = after.get(step["name"])
                if port:
                    done = port["shut"] == (step["command"] == "shutdown")
                    step["status"] = "Done" if done else "Not applied"
                step["clock"] = session.clock
            if error:
                branch["outcome"] = (
                    f"Stopped at {group[0]['device']}: {error}. Check the branch now"
                )
                return branch
        branch["outcome"] = "Completed" + (
            " and saved" if mode == "rollout" else ", not saved to startup-config"
        )
        remember(branch, mode, memory, time.time())
        try:
            # The new position is saved, so the way back needs no separate check.
            states = [
                read_device(d, options, listed, known, connections[d["ip"]])
                for d in devices
                if d["ip"] in connections
            ]
            job.keep(assess(site, states, listed, busy, memory))
        except Exception:
            job.mark(site, "Check this branch again after its last change")
        return branch
    finally:
        # Saved per branch, so one that stops halfway can still be undone.
        if branch.get("steps"):
            remember(branch, mode, memory, time.time())
            job.save()
        for connection in connections.values():
            try:
                connection.disconnect()
            except Exception:
                pass


class Job:
    """Files that outlive a run, and the request to stop one."""

    def __init__(self, out, sites):
        self.stop = out / "stop"
        self.memories_file = out.parent / "branches.json"
        self.checked_file = out.parent / CHECKED
        self.checked = load(self.checked_file)
        self.lock = threading.Lock()
        saved = load(self.memories_file)
        # Every key exists up front: branches run side by side while one is saved.
        blank = {"peak": {}, "opened": {}, "trunk": []}
        self.memories = {**saved}
        for site in sites:
            self.memories[site] = {
                **json.loads(json.dumps(blank)),
                **saved.get(site, {}),
            }

    def stopping(self):
        return self.stop.exists()

    def save(self):
        with self.lock:
            store(self.memories_file, self.memories)

    def mark(self, site, reason):
        """A branch with a reason needs a new check before the next change."""
        with self.lock:
            if site in self.checked:
                self.checked[site]["recheck"] = reason
                store(self.checked_file, self.checked)

    def keep(self, branch):
        """Save a check. One that could not read the router keeps the older one."""
        with self.lock:
            old = self.checked.get(branch["site"], {})
            router = [d for d in branch["devices"] if d["role"] == "router"]
            readable = any(d["access"] == "OK" for d in router)
            if old.get("ready") and not readable:
                return
            self.checked[branch["site"]] = {
                "name": old.get("name", ""),
                **branch,
                "checked": time.time(),
                "recheck": "",
            }
            store(self.checked_file, self.checked)


def run(config, out, result, map_devices, record, request=None):
    options = config["options"]
    devices = config["devices"]["Devices"]
    listed = {d["ip"] for d in devices}
    workers = config["workers"]["Devices"]
    grouped = sites(devices)
    result["mode"] = request["mode"] if request else "check"
    saved = out.parent / "trunks.json"
    known = load(saved)
    job = Job(out, grouped)
    memories = job.memories

    if request:
        chosen = []
        for site in request["sites"]:
            members = grouped.get(site, [])
            account = next((d for d in members if d["role"] == "router"), None)
            found = [
                {**account, "role": "switch", **d}
                for d in request["found"].get(site, [])
                if account and d["ip"] not in listed
            ]
            chosen.append({"site": site, "ip": "", "devices": members + found})
        listed |= {d["ip"] for c in chosen for d in c["devices"]}
        branches = []
        for item, branch in map_devices(
            chosen,
            workers,
            lambda c: execute_site(
                c["site"],
                c["devices"],
                request,
                options,
                listed,
                known,
                memories.get(c["site"], {}),
                job,
            ),
        ):
            if branch is None:
                branch = {
                    **assess(item["site"], [], listed, {}, {}),
                    "steps": [],
                    "outcome": "Stopped unexpectedly. Check the branch now",
                }
            record(result, "Branches", item, branch["outcome"].startswith("Completed"))
            branches.append(branch)
        steps = [s for b in branches for s in b["steps"]]
        result["metrics"] = {
            "steps done": sum(s["status"] == "Done" for s in steps),
            "steps not done": sum(s["status"] != "Done" for s in steps),
        }
    else:
        states = {site: [] for site in grouped}
        taken, batch, found_switches = set(listed), devices, 0
        for round_number in range(DISCOVERY_ROUNDS + 1):
            for device, state in map_devices(
                batch, workers, lambda d: read_device(d, options, listed, known)
            ):
                state = state or blank(device, "Check failed")
                known_addresses = {s["ip"] for s in states[device["site"]]}
                if device.get("found"):
                    if known_addresses & set(state["addresses"]):
                        continue  # Another address of a switch that was already read.
                    found_switches += state["access"] == "OK"
                if state["access"] == "OK" or device.get("found") not in (
                    "ARP",
                    "scan",
                ):
                    record(result, "Devices", device, state["access"] == "OK")
                states[device["site"]].append(state)
            if round_number == DISCOVERY_ROUNDS:
                break
            batch = []
            for site, members in grouped.items():
                account = next((d for d in members if d["role"] == "router"), None)
                for ip, how in discover(
                    members, states[site], options, taken, round_number == 0
                ).items():
                    # The branch account of the router also signs in to its switches.
                    batch.append(
                        {
                            **account,
                            "ip": ip,
                            "hostname": ip,
                            "role": "switch",
                            "found": how,
                        }
                    )
                    taken.add(ip)
            if not batch:
                break
        branches = []
        for site in grouped:
            busy = busy_vlans(states[site], options, memories[site], time.time())
            # Other addresses of a switch that was read are not missing switches.
            read = {a for s in states[site] for a in [s["ip"], *s["addresses"]]}
            branches.append(
                assess(site, states[site], listed | read, busy, memories[site])
            )
        job.save()
        result["metrics"] = {
            "branches ready": sum(b["ready"] for b in branches),
            "on SD-WAN": sum(b["position"] == "SD-WAN" for b in branches),
            "on router": sum(b["position"] == "Router" for b in branches),
            "switches found": found_switches,
        }
    labels = {d["site"]: d.get("label", "") for d in devices}
    for branch in branches:
        # The address identifies a branch; its router supplies a readable name.
        router = next((d for d in branch["devices"] if d["role"] == "router"), {})
        name = router.get("hostname", "")
        branch["name"] = labels.get(branch["site"]) or (
            directory.site_name(name) if name not in ("", branch["site"]) else ""
        )
    result["branches"] = branches
    if not request:
        for branch in branches:
            job.keep(branch)
    if request:
        result["requestedBy"] = request["by"]
    saved.write_text(json.dumps(known), encoding="utf8")
    book = Workbook()
    book.remove(book.active)
    audit.add_sheet(
        book,
        "Branches",
        ["Site", "Position at check", "Ready", "Outcome", "Blocked by", "Notes"],
        [
            [
                b["name"] or b["site"],
                b["position"],
                "Yes" if b["ready"] else "No",
                b.get("outcome", "Checked, nothing changed"),
                "; ".join(b["blocked"]),
                "; ".join(b["notes"]),
            ]
            for b in branches
        ],
    )
    audit.add_sheet(
        book,
        "Interfaces",
        ["Site", "Device", "IP", "Interface", "Use", "State", "Description"],
        [
            [
                b["name"] or b["site"],
                i["device"],
                i["ip"],
                i["name"],
                f"VLAN {i['vlan']}" if "vlan" in i else "SD-WAN trunk",
                i["state"],
                i.get("description", ""),
            ]
            for b in branches
            for i in [*b["vlans"], *b["trunks"]]
        ],
    )
    audit.add_sheet(
        book,
        "Steps",
        ["Site", "Direction", "Order", "Device", "IP", "Interface", "Command", "Reason"]
        + ["Status", "Device clock"],
        [
            [
                b["name"] or b["site"],
                mode,
                order,
                s["device"],
                s["ip"],
                s["name"],
                s["command"],
                s.get("reason", ""),
                s.get("status", "Planned"),
                s.get("clock", ""),
            ]
            for b in branches
            for mode, steps in (
                [(result["mode"], b["steps"])] if request else b["plans"].items()
            )
            for order, s in enumerate(steps, 1)
        ],
    )
    book.save(out / "cutover.xlsx")
