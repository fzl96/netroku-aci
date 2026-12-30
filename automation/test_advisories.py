"""Security Advisories tests. Devices and Cisco's list are simulated."""

import gzip
import json
import re
import sys
from pathlib import Path

import pytest
import requests
from openpyxl import load_workbook

import advisories
import advisory_feed as feed
import advisory_rules as rules
import advisory_upgrades as upgrades
import audit
import collectors

CONFIG = """hostname R1
no ip http server
no ip http secure-server
snmp-server community example-community RO
end
"""
XE = """Cisco IOS XE Software, Version 17.09.04a
cisco C1111-8P (1RU) processor with 1450000K/6147K bytes of memory.
"""


def test_software_versions():
    assert advisories.software(XE) == ("iosxe", "17.9.4a", "C1111-8P")
    old = "Cisco IOS XE Software, Version 03.16.04b.S - Extended Support Release"
    assert advisories.software(old)[:2] == ("iosxe", "3.16.4bS")
    ios = (
        "Cisco IOS Software, C2960X Software (C2960X-UNIVERSALK9-M), Version 15.2(7)E3, "
        "RELEASE SOFTWARE (fc3)\nModel number                    : WS-C2960X-24PS-L\n"
    )
    assert advisories.software(ios) == ("ios", "15.2(7)E3", "WS-C2960X-24PS-L")
    nxos = "Software\n  NXOS: version 9.3(8)\nHardware\n  cisco Nexus9000 C93180YC-FX Chassis"
    assert advisories.software(nxos) == ("nxos", "9.3(8)", "Nexus9000 C93180YC-FX")


class Device:
    config = CONFIG

    def send_command(self, command, **_):
        assert command in advisories.ALLOWED
        if command == audit.CLOCK:
            return "10:15:30.123 UTC Mon Jan 5 2026"
        replies = {audit.VERSION: XE, rules.CONFIG: self.config}
        return replies.get(command, "% Invalid input detected at '^' marker.")

    def enable(self):
        pass

    def disconnect(self):
        pass


class Response:
    def __init__(self, status, body):
        self.status_code, self.body = status, body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError("failed", response=self)

    def json(self):
        return self.body


def advisory(identifier, severity, title="Example", version="17.9.4a", day=5):
    """A row of Cisco's public list and the CSAF file behind it."""
    row = {
        "identifier": identifier,
        "title": title,
        "severity": severity,
        "cve": "CVE-2026-0001,CVE-2026-0002",
        "firstPublished": "2026-01-02T16:00:00.000+0000",
        "lastPublished": f"2026-01-{day:02}T16:00:00.000+0000",
    }
    product = {"name": version, "product_id": "P1"}
    release = {"category": "product_version", "name": version, "product": product}
    family = {
        "category": "product_family",
        "name": "Cisco IOS XE Software",
        "branches": [release],
    }
    csaf = {
        "product_tree": {"branches": [{"category": "vendor", "branches": [family]}]},
        "vulnerabilities": [{"product_status": {"known_affected": ["P1"]}}],
    }
    return row, csaf


@pytest.fixture
def run(tmp_path, monkeypatch):
    def connect(**params):
        if params["host"] == "192.0.2.2":
            raise audit.NetmikoTimeoutException("password in message")
        return Device()

    bundled = tmp_path / "bundled.gz"
    # Neighboring releases share three advisories, so a gap between them stands out.
    shared = {
        f"cisco-sa-old-{n}": {
            **{"title": "Old", "severity": "Low", "cves": "", "first": "", "last": ""},
            "versions": {"iosxe": ["17.8.1", "17.8.9"]},
        }
        for n in range(3)
    }
    index = {"updated": "2026-01-01", "advisories": shared}
    bundled.write_bytes(gzip.compress(json.dumps(index).encode()))
    monkeypatch.setattr(feed, "BUNDLED", bundled)
    monkeypatch.setattr(audit, "ConnectHandler", connect)
    monkeypatch.setattr(feed, "PAUSE_SECONDS", 0)
    monkeypatch.setattr(feed.time, "sleep", lambda _: None)
    calls = []

    def go(name, published, status=200):
        def get(self, url, timeout):
            calls.append(url)
            if "?" in url:
                offset = int(re.search(r"offset=(\d+)", url)[1])
                rows = [row for row, _ in published]
                rows.sort(key=lambda r: r["lastPublished"], reverse=True)
                return Response(status, rows[offset : offset + feed.PAGE])
            files = {row["identifier"]: csaf for row, csaf in published}
            found = files[url.rsplit("/", 1)[1].removesuffix(".json")]
            return Response(200 if found else 404, found)

        monkeypatch.setattr(requests.Session, "get", get)
        device = dict(device_type="cisco_xe", username="u", password="example-secret")
        config = {
            "devices": {
                "Devices": [
                    {**device, "hostname": f"R{i}", "ip": f"192.0.2.{i}"}
                    for i in (1, 2)
                ]
            },
            "workers": {"Devices": 2},
            "options": {},
            "webex": "off",
        }
        result = collectors.execute("security-advisories", config, tmp_path / name)
        book = load_workbook(tmp_path / name / "security-advisories.xlsx")
        return result, book, calls

    return go


def table(book, sheet):
    header, *rows = book[sheet].values
    return [dict(zip(header, row)) for row in rows]


def test_advisories_and_new_ones(run):
    one = advisory("cisco-sa-one", "High")
    result, book, calls = run("1", [one])
    assert result["status"] == "partial" and result["warnings"] == []
    # Nothing about a device leaves the worker.
    assert "17.9" not in str(calls) and "192.0.2" not in str(calls)
    assert result["metrics"]["new advisories"] == 0
    assert [d["Status"] for d in table(book, "Devices")] == ["Attention", "No data"]
    calls.clear()
    result, book, _ = run("2", [one, advisory("cisco-sa-two", "Critical", day=6)])
    # Only the new advisory is read.
    assert len(calls) == 2 and "cisco-sa-two" in calls[1]
    newest = table(book, "Advisories")[0]
    assert (newest["Severity"], newest["New"]) == ("Critical", "New")
    assert newest["CVEs"] == "CVE-2026-0001, CVE-2026-0002"
    assert result["metrics"]["new advisories"] == 1
    # Cisco can withdraw a release from an advisory later.
    result, book, _ = run(
        "3", [advisory("cisco-sa-two", "Critical", version="17.1.1", day=7)]
    )
    assert [r["Advisory"] for r in table(book, "Advisories")] == ["cisco-sa-one"]


def test_configuration_decides_the_result(run, monkeypatch, tmp_path):
    items = [
        advisory("cisco-sa-webui-dos-qdc7qx3", "Critical"),
        advisory("cisco-sa-snmp-x4LPhte", "High"),
        advisory("cisco-sa-not-known-yet", "High"),
        advisory(
            "cisco-sa-wlc",
            "High",
            "Cisco IOS XE Wireless Controller Software Vulnerability",
        ),
    ]
    result, book, _ = run("1", items)
    verdicts = {r["Advisory"][9:]: r["Result"] for r in table(book, "Findings")}
    assert verdicts == {
        "webui-dos-qdc7qx3": rules.CLEAR,
        "snmp-x4LPhte": rules.AFFECTED,
        "not-known-yet": rules.REVIEW,
        "wlc": rules.CLEAR,
    }
    device = table(book, "Devices")[0]
    assert [device[v] for v in advisories.VERDICTS] == [1, 1, 2]
    assert (device["Critical"], device["High"]) == (0, 1)
    assert device["Status"] == "Upgrade" and device["Recommended"] == "17.15.6"
    assert result["metrics"]["configurations compared"] == 1
    saved = [p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()]
    assert not any(b"example-community" in data for data in saved)

    # A cut-off configuration proves nothing, so every advisory of the version counts.
    monkeypatch.setattr(Device, "config", CONFIG.replace("end\n", ""))
    result, book, _ = run("2", items)
    device = table(book, "Devices")[0]
    assert device["Configuration"] == "Not compared" and device["High"] == 3
    assert {r["Result"] for r in table(book, "Findings")} == {advisories.NOT_COMPARED}


def test_missing_data_is_not_reported_as_safe(run, monkeypatch):
    def device(book):
        return table(book, "Devices")[0]

    _, book, _ = run("1", [])
    assert device(book)["Lookup"] == "None listed by Cisco"
    assert device(book)["Status"] == "OK"
    result, book, _ = run("2", [], status=500)
    assert "list of 2026-01-01" in result["warnings"][0]
    assert device(book)["Status"] == "OK"  # The saved list still covers this release.
    monkeypatch.setattr(sys.modules[__name__], "XE", XE.replace("17.09.04a", "17.8.4"))
    _, book, _ = run("3", [])
    assert device(book)["Status"] == "Attention"
    assert "unknown" in device(book)["Lookup"]
    # A file that cannot be read is asked for again next time.
    row, csaf = advisory("cisco-sa-late", "High", version="17.8.4")
    result, _, _ = run("4", [(row, None)])
    assert "cisco-sa-late" in result["warnings"][0]
    result, book, _ = run("5", [(row, csaf)])
    assert result["warnings"] == [] and device(book)["Lookup"] == "Advisories listed"


def test_bundled_index_and_version_names():
    index = feed.load(Path("missing"))
    known = feed.by_version(index)
    assert len(index["advisories"]) > 700
    assert "cisco-sa-snmp-x4LPhte" in known["iosxe", "17.9.4a"]
    assert not feed.unlisted("iosxe", "17.9.4a", known)
    assert feed.unlisted("ios", "12.2(99)SE1", known)
    assert not feed.unlisted("ios", "15.2(7)E99", known)
    assert feed.normal("03.16.04b.S") == "3.16.4bs"
    assert feed.normal("15.2(7)E3") == "15.2(7)e3"


def test_nxos_counts_on_nexus_only():
    host = {"name": "Cisco MDS 9000 Series", "product_id": "H"}
    system = {"name": "9.3(8)", "product_id": "S"}
    family = {"category": "product_family", "name": "Cisco NX-OS Software"}
    branches = [
        {**family, "branches": [{"name": "9.3(8)", "product": system}]},
        {"category": "product_name", "name": host["name"], "product": host},
    ]
    link = {
        "product_reference": "S",
        "relates_to_product_reference": "H",
        "full_product_name": {"product_id": "S:H"},
    }
    tree = {"branches": branches, "relationships": [link]}
    status = {"product_status": {"known_affected": ["S:H"]}}
    document = {"product_tree": tree, "vulnerabilities": [status]}
    assert feed.affected(document) == {}
    host["name"] = "Cisco Nexus 9000 Series Switches"
    assert feed.affected(document) == {"nxos": ["9.3(8)"]}


def test_recommended_releases():
    target, path, note, source = upgrades.recommend("C1111-8P", "17.3.4a")
    assert (target, path) == ("17.15.6", "17.9.x") and "ROMMON" in note
    assert source.startswith("https://www.cisco.com/")
    assert upgrades.recommend("C1111-8P", "17.9.4a")[1] == ""
    assert upgrades.recommend("C9300-48T", "17.18.4")[2].startswith("Already")
    assert upgrades.recommend("WS-C2960X-24PS-L", "15.2(7)E3")[0] == "15.2(7)E13"
    assert upgrades.recommend("WS-C2960-24TT-L", "12.2(55)SE5")[0] == ""
    assert upgrades.recommend("Unknown", "1.1") == ("", "", "", "")
