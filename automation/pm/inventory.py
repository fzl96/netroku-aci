"""Read make_pm device sheets and legacy DC / Tower credential layouts."""

import csv
import io
import re
from ipaddress import IPv4Address
from settings import Invalid

PLATFORMS = {"cisco_xe", "cisco_nxos", "cisco_apic"}
EMPTY = {"", "-", "n/a", "none", "na"}


def rows(text):
    if (
        not isinstance(text, str)
        or not text.strip()
        or "\ufffd" in text
        or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", text)
    ):
        raise Invalid("Choose a nonempty UTF-8 CSV.")
    text = text.lstrip("\ufeff").strip()
    sep = (
        ";"
        if text.splitlines()[0].count(";") > text.splitlines()[0].count(",")
        else ","
    )
    try:
        return [
            (i, row)
            for i, row in enumerate(
                csv.reader(io.StringIO(text), delimiter=sep, strict=True), 1
            )
            if any(s.strip() for s in row)
        ]
    except csv.Error as error:
        raise Invalid("Check CSV quoting.") from error


def devices(text):
    records = rows(text)
    if len(records) < 2:
        raise Invalid("Include a header and at least one device.")
    headers = [h.strip().lower() for h in records[0][1]]
    if "hostname" not in headers:
        raise Invalid("The device CSV needs a Hostname column.")
    items = []
    for number, values in records[1:]:
        source = dict(zip(headers, (s.strip() for s in values)))
        item = {
            key: source.get(key, "")
            for key in ("hostname", "ip", "pn", "sn", "rack", "ru", "location", "no")
        }
        if not item["hostname"] or len(item["hostname"]) > 120:
            raise Invalid(f"Device row {number} needs a hostname up to 120 characters.")
        item["no"] = item["no"] or str(len(items) + 1)
        slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", item["hostname"])[:60]
        item["id"] = f"{len(items)+1:04d}-{slug}"
        items.append(item)
    return items


def address(value, line):
    try:
        return str(IPv4Address(value))
    except ValueError as e:
        raise Invalid(f"Check IPv4 addresses in credential row {line}.") from e


def ping(value, line):
    if value.lower() in EMPTY:
        return ""
    value = " ".join(value.split())
    match = re.fullmatch(
        r"ping (?:vrf [\w.-]+ )?([\d.]+)(?: vrf [\w.-]+| -c (?:[1-9]|10))?", value
    )
    if not match:
        raise Invalid(
            f"Credential row {line} needs a supported gateway ping or an empty field."
        )
    address(match[1], line)
    return value


def match_credentials(text, items):
    by_name = {}
    for item in items:
        by_name.setdefault(item["hostname"].casefold(), []).append(item)
    result = {}
    ambiguous = set()
    for line, row in rows(text):
        if len(row) > 1 and row[1].strip().lower() == "hostname":
            continue
        if len(row) == 11 and row[4].strip().lower() in PLATFORMS:
            row = row[:3] + row[4:]
        if len(row) != 10:
            raise Invalid(
                f"Expected 10 DC or 11 Tower fields in credential row {line}."
            )
        name = row[1].strip()
        candidates = by_name.get(name.casefold(), [])
        ip = row[4].strip()
        if not candidates or ip.lower() in EMPTY:
            continue
        exact = [d for d in candidates if d["ip"] == ip]
        candidates = exact or [d for d in candidates if d["ip"].lower() in EMPTY]
        if not candidates:
            continue
        if (
            len(candidates) != 1
            or candidates[0]["id"] in result
            or candidates[0]["id"] in ambiguous
        ):
            for item in candidates:
                ambiguous.add(item["id"])
                result.pop(item["id"], None)
            continue
        platform = row[3].strip().lower()
        if platform not in PLATFORMS or not row[5].strip() or not row[6]:
            raise Invalid(
                f"Check the device type and login fields in credential row {line}."
            )
        leaf, apic = row[8].strip(), row[9].strip()
        if platform != "cisco_apic" or apic.lower() in EMPTY or apic == "0":
            leaf, apic = "", ""
        elif not leaf.isdigit():
            raise Invalid(f"Check the leaf ID on credential row {line}.")
        else:
            apic = address(apic, line)
        result[candidates[0]["id"]] = dict(
            hostname=name,
            ip=address(ip, line),
            device_type=platform,
            username=row[5].strip(),
            password=row[6],
            gateway=ping(row[7].strip(), line),
            leaf=leaf,
            apic=apic,
        )
    if not result:
        raise Invalid(
            "No usable credentials match this project. Check Hostname and IP."
        )
    return result, sorted(ambiguous)
