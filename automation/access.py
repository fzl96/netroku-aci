"""Shared sign-in accounts and typed device lists for the features that visit devices directly.

An administrator saves the accounts once. Each device then tries them in a fixed order:
SSH with each account, then Telnet with each account. The first one that works is used.
"""

import ipaddress
import re

import options

FEATURE = "access"
ACCOUNTS = ("Primary", "Secondary")
WIRELESS = "Wireless"  # Optional, used for controllers instead of the other accounts.
MAX_TARGETS = 2000
# Last octets switches use at a branch. Two addresses in the range belong to a gateway.
HOSTS = [*range(65, 77), 79, 80]
# Groups an administrator fills in with addresses, and the driver used for them.
TARGETS = {
    "branch-audit": {"Devices": "Devices"},
    "branch-discovery": {"Routers": "Branch routers", "Head office": "Head office"},
    "security-advisories": {"Devices": "Devices"},
    "cutover": {"Devices": "Branch routers"},
    "wlc-checklist": {"Catalyst 9800": "Catalyst 9800", "AireOS": "AireOS"},
}
# Features that can add the switches behind each listed router.
DISCOVER = ("branch-audit", "security-advisories")


class AccessError(ValueError):
    pass


def is_address(text):
    try:
        ipaddress.IPv4Address(text)
        return True
    except ValueError:
        return False


def parse_targets(text, label):
    """[{ip, name}] from pasted text. One address may be followed by a branch name."""
    if not isinstance(text, str) or len(text) > 500_000:
        raise AccessError(f"Check the addresses under {label}.")
    found = {}
    for number, line in enumerate(text.splitlines(), 1):
        words = list(filter(None, re.split(r"[\s,;]+", line)))
        ips = [word for word in words if is_address(word)]
        rest = [word for word in words if not is_address(word)]
        name = " ".join(rest)
        if rest and (len(ips) != 1 or not re.match(r"[A-Za-z][\w .()/-]{0,79}$", name)):
            raise AccessError(
                f"{label}, line {number}: “{rest[0][:40]}” is not an address."
            )
        for ip in ips:
            found.setdefault(ip, {"ip": ip, "name": name})
    if len(found) > MAX_TARGETS:
        raise AccessError(f"List at most {MAX_TARGETS} addresses under {label}.")
    return list(found.values())


def saved_targets(feature, config):
    """Saved lists. A profile from the CSV version keeps its addresses."""
    if "targets" in config or feature not in TARGETS:
        return config.get("targets", {})
    result = {}
    for group, devices in config.get("devices", {}).items():
        for d in devices:
            target = group
            if feature == "wlc-checklist":
                aireos = d["device_type"] == "cisco_wlc"
                target = "AireOS" if aireos else "Catalyst 9800"
            if d.get("role") != "switch":
                item = {"ip": d["ip"], "name": d.get("site", "")}
                result.setdefault(target, []).append(item)
    return result


def as_text(items):
    return "\n".join(f"{i['ip']} {i['name']}".strip() for i in items)


def update_targets(feature, data, old):
    targets = dict(saved_targets(feature, old))
    if data is None:
        return targets
    if not isinstance(data, dict):
        raise AccessError("Invalid device list.")
    for group, label in TARGETS[feature].items():
        if group in data:
            targets[group] = parse_targets(data[group], label)
    return targets


def public(config):
    dnac = config.get("dnac", {})
    accounts = config.get("accounts", {})
    return {
        "accounts": [
            {
                "key": key,
                "username": accounts.get(key, {}).get("username", ""),
                "saved": bool(accounts.get(key, {}).get("password")),
            }
            for key in (*ACCOUNTS, WIRELESS)
        ],
        "telnet": config.get("telnet", True),
        "hosts": " ".join(map(str, config.get("hosts") or HOSTS)),
        "dnac": {
            "url": dnac.get("url", ""),
            "username": dnac.get("username", ""),
            "saved": bool(dnac.get("password")),
        },
    }


def credentials(data, old, label):
    """A blank password keeps the saved one. A blank username clears the account."""
    data = data if isinstance(data, dict) else {}
    username, password = data.get("username", ""), data.get("password", "")
    if any(
        not isinstance(v, str) or len(v) > 256 or re.search(r"[\r\n\x00]", v)
        for v in (username, password)
    ):
        raise AccessError(f"Check {label}.")
    username = username.strip()
    if not username:
        return {}
    if not password and username == old.get("username"):
        password = old.get("password", "")
    if not password:
        raise AccessError(f"Enter the password for {label}.")
    return {"username": username, "password": password}


def configure(data, old):
    accounts = data.get("accounts") if isinstance(data.get("accounts"), dict) else {}
    saved = old.get("accounts", {})
    result = {"accounts": {}, "telnet": data.get("telnet") is not False}
    for key in (*ACCOUNTS, WIRELESS):
        found = credentials(accounts.get(key), saved.get(key, {}), f"{key} account")
        if found:
            result["accounts"][key] = found
    if not result["accounts"]:
        raise AccessError("Enter at least one account.")
    try:
        result["hosts"] = options.parse("octets", str(data.get("hosts") or ""))
    except ValueError as exc:
        raise AccessError("Check the switch address range, such as 65-80.") from exc
    dnac = data.get("dnac") if isinstance(data.get("dnac"), dict) else {}
    url = str(dnac.get("url") or "").strip().rstrip("/")
    result["dnac"] = {}
    if url:
        if not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::\d{1,5})?", url):
            raise AccessError("Enter the Catalyst Center address as https://host.")
        previous = old.get("dnac", {})
        # A saved password is never sent to a different server.
        previous = previous if previous.get("url") == url else {}
        login = credentials(dnac, previous, "Catalyst Center")
        if not login:
            raise AccessError("Enter the Catalyst Center username.")
        result["dnac"] = {"url": url, **login}
    return result


def logins(config, wireless=False):
    saved = config.get("accounts", {})
    keys = (WIRELESS,) if wireless and WIRELESS in saved else ACCOUNTS
    accounts = [(key, saved[key]) for key in keys if key in saved]
    telnet = not wireless and config.get("telnet", True)
    methods = ("ssh", "telnet") if telnet else ("ssh",)
    return [
        {"method": method, "account": key, **login}
        for method in methods
        for key, login in accounts
    ]


def prepare(feature, config, shared):
    """The run configuration with devices built from the typed addresses."""
    if feature not in TARGETS:
        return config
    wireless = feature == "wlc-checklist"
    candidates = logins(shared, wireless)
    if not candidates:
        raise AccessError("Add a sign-in account first. Choose Accounts.")
    devices = {}
    for group, items in saved_targets(feature, config).items():
        kind = "cisco_ios"
        if wireless:
            kind = "cisco_wlc" if group == "AireOS" else "cisco_xe"
        for item in items:
            devices.setdefault("Controllers" if wireless else group, []).append(
                {
                    "ip": item["ip"],
                    # An address is replaced by the prompt after the first sign-in.
                    "hostname": (item["name"] if wireless else "") or item["ip"],
                    "site": item["ip"],
                    "label": item["name"],
                    "role": "router",
                    "device_type": kind,
                    "username": candidates[0]["username"],
                    "password": candidates[0]["password"],
                    "logins": candidates,
                }
            )
    if not devices:
        raise AccessError("Enter at least one address.")
    return {
        **config,
        "devices": devices,
        "options": {**config.get("options", {}), "hosts": shared.get("hosts") or HOSTS},
    }
