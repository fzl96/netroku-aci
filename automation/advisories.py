"""Cisco security advisories for listed devices, matched by version and configuration."""

import json
import re
from collections import Counter

import requests
from openpyxl import Workbook

import advisory_feed as feed
import advisory_rules as rules
import advisory_upgrades as upgrades
import audit

ALLOWED = {audit.VERSION, audit.CLOCK, *rules.COMMANDS}
SEVERITIES = ("Critical", "High", "Medium", "Low", "Informational")
VERDICTS = (rules.AFFECTED, rules.REVIEW, rules.CLEAR)
NOT_COMPARED = "Matches the version"
DEVICES = ["Hostname", "IP", "Access", "Status", "Model", "Software", "Version"]
DEVICES += ["Lookup", "Configuration", *VERDICTS, *SEVERITIES[:3], "Recommended"]
DEVICES += ["Upgrade through", "Upgrade note", "Source", "Device clock"]
FINDINGS = ["Hostname", "IP", "Model", "Version", "Severity", "Result", "Reason"]
FINDINGS += ["Advisory", "Title", "Link"]
ADVISORIES = ["Severity", "New", "Advisory", "Title", "CVEs", "Published"]
ADVISORIES += ["Updated", "Software", "Version", "Devices", *VERDICTS, "Link"]


def software(text):
    """(Cisco OS type, version as Cisco lists it, model)."""
    nxos = re.search(r"^\s*(?:NXOS|system):\s+version\s+(\S+)", text, re.M | re.I)
    if nxos:
        model = re.search(r"^\s*cisco (Nexus\s?\S+(?: C\S+)?)", text, re.M | re.I)
        return "nxos", nxos[1], model[1] if model else ""
    release = audit.version(text)[0]
    model = re.search(r"^Model Number\s*:\s*(\S+)", text, re.M | re.I) or re.search(
        r"^cisco (\S+) .*(?:processor|memory)", text, re.M | re.I
    )
    model = model[1] if model else ""
    if not release or "(" in release:
        return "ios", release, model
    # 17.09.04a is listed as 17.9.4a, and 03.16.04b.S as 3.16.4bS.
    release = re.sub(r"^(\d+\.\d+\.\d+[a-z]*)\.([A-Z]+)$", r"\1\2", release)
    release = ".".join(re.sub(r"^0+(?=\d)", "", part) for part in release.split("."))
    return "iosxe", release, model


def read_device(device):
    connection, access = audit.connect(device)
    if not connection:
        return access, None
    try:
        session = audit.Session(connection, ALLOWED)
        version = session.show(audit.VERSION) or ""
        kind, release, model = software(version)
        state = None
        if release and kind != "nxos":
            state = rules.State(kind, release, model, read_state(session), version)
        return "OK", (kind, release, model, session.clock, state)
    except Exception:
        return "Session interrupted", None
    finally:
        connection.disconnect()


def read_state(session):
    """{command: output}. The output stays in memory and is never saved."""
    outputs = {}
    for command in rules.COMMANDS:
        try:
            output = session.show(command)
        except Exception:
            break  # A late answer could be mistaken for the next command's.
        outputs[command] = "" if output is None and session.unsupported else output
        if command == rules.CONFIG and not output:
            break
    return outputs


def assess(details, items):
    """[(verdict, reason, advisory)] for one device."""
    kind, _, _, _, state = details
    findings = []
    for item in items:
        if state and state.config:
            verdict, reason = rules.judge(item["id"], item["title"], state)
        else:
            verdict = NOT_COMPARED
            reason = (
                "Configuration is compared on IOS and IOS XE only"
                if kind == "nxos"
                else "The configuration was not read completely"
            )
        findings.append((verdict, reason, item))
    return findings


def lookup(versions, saved):
    """({version: advisories}, known versions, warnings) from Cisco's public list."""
    index, warnings = feed.load(saved), []
    try:
        failed = feed.update(index)
        temporary = saved.with_suffix(".tmp")
        temporary.write_text(json.dumps(index), encoding="utf8")
        temporary.replace(saved)
        if failed:
            warnings.append("Cisco did not answer for " + ", ".join(failed) + ".")
    except (requests.RequestException, ValueError, KeyError, TypeError):
        warnings.append(
            "The worker cannot reach sec.cloudapps.cisco.com. "
            f"Results use Cisco's list of {feed.load(saved)['updated'][:10]}."
        )
        index = feed.load(saved)
    known = feed.by_version(index)
    found = {}
    for kind, version in versions:
        identifiers = known.get((kind, feed.normal(version)), ())
        found[kind, version] = [
            {"id": identifier, **index["advisories"][identifier]}
            for identifier in sorted(identifiers)
            if identifier in index["advisories"]
        ]
    return found, known, warnings


def status(assessed, compared, missing):
    """What to do with a device. A gap in the data is never called clean."""
    counted = rules.AFFECTED if compared else NOT_COMPARED
    if any(v == counted and i["severity"] in SEVERITIES[:2] for v, _, i in assessed):
        return "Upgrade"
    if missing or any(verdict != rules.CLEAR for verdict, _, _ in assessed):
        return "Attention"
    return "OK"


def run(config, out, result, map_devices, record):
    readings, versions = [], Counter()
    for device, outcome in map_devices(
        config["devices"]["Devices"], config["workers"]["Devices"], read_device
    ):
        access, details = outcome or ("Session interrupted", None)
        if details and not details[1]:
            access, details = "Version not readable", None
        record(result, "Devices", device, bool(details))
        readings.append((device, access, details))
        if details:
            versions[details[:2]] += 1
    found, listed, warnings = lookup(sorted(versions), out.parent / "advisories.json")

    saved = out.parent / "latest.json"
    try:
        known = json.loads(saved.read_text(encoding="utf8"))
    except (OSError, ValueError):
        known = {}
    rank = {severity: i for i, severity in enumerate(SEVERITIES)}
    order = {verdict: i for i, verdict in enumerate((*VERDICTS[:2], NOT_COMPARED))}
    devices, findings, results = [], [], {}
    totals = Counter()
    for device, access, details in readings:
        kind, version, model, clock, state = details or ("", "", "", "", None)
        shown = audit.access_text(device, access)
        row = [device["hostname"], device["ip"], shown]
        if not details:
            devices.append([*row, "No data"] + [""] * (len(DEVICES) - 5) + [clock])
            totals["no data"] += 1
            continue
        items = found[kind, version]
        missing = not items and feed.unlisted(kind, version, listed)
        assessed = assess(details, items)
        compared = bool(state and state.config)
        verdicts = Counter(verdict for verdict, _, _ in assessed)
        # Without a configuration, every advisory of the version counts.
        counted = rules.AFFECTED if compared else NOT_COMPARED
        severities = Counter(i["severity"] for v, _, i in assessed if v == counted)
        totals.update({s: 1 for s in SEVERITIES[:2] if severities[s]})
        totals["compared"] += compared
        decision = status(assessed, compared, missing)
        totals[decision] += 1
        lookup_text = "Advisories listed" if items else "None listed by Cisco"
        devices.append(
            [*row, decision, model, kind, version]
            + ["Version unknown to Cisco's list, check it" if missing else lookup_text]
            + ["Compared" if compared else "Not compared"]
            + [verdicts[v] if compared else "" for v in VERDICTS]
            + [severities[s] for s in SEVERITIES[:3]]
            + [*upgrades.recommend(model, version), clock]
        )
        for verdict, reason, item in assessed:
            results.setdefault((kind, version, item["id"]), Counter())[verdict] += 1
            findings.append(
                [device["hostname"], device["ip"], model, version]
                + [item["severity"], verdict, reason, item["id"], item["title"]]
                + [feed.PAGE_URL.format(item["id"])]
            )
    findings.sort(key=lambda r: (order.get(r[5], 9), rank.get(r[4], 9)))

    rows, fresh = [], set()
    for (kind, version), items in found.items():
        name = f"{kind} {version}"
        for item in items:
            new = name in known and item["id"] not in known[name]
            if new:
                fresh.add(item["id"])
            verdicts = results[kind, version, item["id"]]
            rows.append(
                [item["severity"], "New" if new else "", item["id"], item["title"]]
                + [item["cves"].replace(",", ", "), item["first"], item["last"][:10]]
                + [kind, version, versions[kind, version]]
                + [verdicts[v] for v in VERDICTS]
                + [feed.PAGE_URL.format(item["id"])]
            )
        known[name] = [item["id"] for item in items]
    rows.sort(key=lambda r: r[6], reverse=True)
    rows.sort(key=lambda r: (rank.get(r[0], 9), not r[1]))

    result["metrics"] = {
        "versions": len(versions),
        "need an upgrade": totals["Upgrade"],
        "need attention": totals["Attention"],
        "OK": totals["OK"],
        "configurations compared": totals["compared"],
        "devices with critical": totals["Critical"],
        "devices with high": totals["High"],
        "new advisories": len(fresh),
    }
    result["warnings"] = warnings
    book = Workbook()
    book.remove(book.active)
    audit.add_sheet(book, "Devices", DEVICES, devices)
    if findings:
        audit.add_sheet(book, "Findings", FINDINGS, findings)
    if rows:
        audit.add_sheet(book, "Advisories", ADVISORIES, rows)
    book.save(out / "security-advisories.xlsx")
    temporary = saved.with_suffix(".tmp")
    temporary.write_text(json.dumps(known), encoding="utf8")
    temporary.replace(saved)
