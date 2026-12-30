"""Branches & HO tests with simulated devices. Addresses use documentation ranges."""

from openpyxl import load_workbook

import audit
import branches
import collectors

ROUTER_INVENTORY = """NAME: "Chassis", DESCR: "Cisco C1111-8P Chassis"
PID: C1111-8P          , VID: V01  , SN: SERIAL00001
NAME: "Power Supply Module 0", DESCR: "External Power Supply Module"
PID: PWR-12V           , VID: V01  , SN: POWER000001
"""
STACK = """NAME: "1", DESCR: "WS-C2960X-24PS-L"
PID: WS-C2960X-24PS-L  , VID: V05  , SN: SERIAL00011
NAME: "2", DESCR: "WS-C2960X-24PS-L"
PID: WS-C2960X-24PS-L  , VID: V05  , SN: SERIAL00012
"""
ARP = """Protocol  Address          Age (min)  Hardware Addr   Type   Interface
Internet  192.0.2.65              -   0000.5e00.5301  ARPA   Vlan1
Internet  192.0.2.66              3   0000.5e00.5302  ARPA   Vlan1
Internet  192.0.2.67              0   Incomplete      ARPA
Internet  192.0.2.90              1   0000.5e00.5303  ARPA   Vlan1
"""
CDP = """-------------------------
Device ID: SW-EAST-2.example.net
Entry address(es):
  IP address: 192.0.2.68
Platform: cisco WS-C2960X-24PS-L,  Capabilities: Switch IGMP
-------------------------
Device ID: AP-1
Entry address(es):
  IP address: 192.0.2.70
Platform: cisco AIR,  Capabilities: Trans-Bridge
"""
ROUTER = {branches.INVENTORY: ROUTER_INVENTORY, branches.ARP: ARP, branches.CDP: CDP}
SWITCH = {branches.INVENTORY: STACK}


class Device:
    def __init__(self, prompt, replies):
        self.prompt, self.replies, self.sent = prompt, replies, []

    def find_prompt(self):
        return self.prompt + "#"

    def send_command(self, command, **_):
        self.sent.append(command)
        if command == audit.CLOCK:
            return "10:15:30.123 UTC Mon Jan 5 2026"
        return self.replies.get(command, "% Invalid input detected")

    def enable(self):
        pass

    def disconnect(self):
        pass


def collect(monkeypatch, folder, network):
    used = []

    def connect(**params):
        if params["host"] not in network:
            raise audit.NetmikoTimeoutException("password in message")
        used.append(network[params["host"]])
        return used[-1]

    monkeypatch.setattr(audit, "ConnectHandler", connect)

    def listed(site, hostname, ip):
        login = {"username": "user", "password": "example-secret"}
        device = {"site": site, "hostname": hostname, "ip": ip}
        return [{**device, **login, "device_type": "cisco_xe"}]

    config = {
        "devices": {
            "Routers": listed("East", "RT-EAST", "192.0.2.65"),
            "Head office": listed("HQ", "CORE", "198.51.100.1"),
        },
        "workers": {"Routers": 2, "Head office": 2},
        "options": {"hosts": list(range(65, 81))},
        "webex": "off",
    }
    result = collectors.execute("branch-discovery", config, folder)
    rows = load_workbook(folder / "branches.xlsx")["Devices"].values
    header = next(rows)
    return result, {r[4]: dict(zip(header, r)) for r in rows}, used


def test_discovery_and_devices_that_disappear(tmp_path, monkeypatch):
    network = {
        "192.0.2.65": Device("RT-EAST", ROUTER),
        "192.0.2.66": Device("SW-EAST-1", SWITCH),
        "192.0.2.68": Device("SW-EAST-2", SWITCH),
        "198.51.100.1": Device("CORE", SWITCH),
    }
    result, rows, used = collect(monkeypatch, tmp_path / "1", network)
    assert result["status"] == "success"
    assert set(rows) == set(network)  # Incomplete ARP and access points are left out.
    assert rows["192.0.2.65"]["Serial number"] == "SERIAL00001"
    assert rows["192.0.2.66"]["Serial number"] == "SERIAL00011, SERIAL00012"
    assert rows["192.0.2.68"]["Found through"] == "CDP on 192.0.2.65"
    assert rows["198.51.100.1"]["Group"] == "Head office"
    for device in used:
        assert set(device.sent) <= branches.ALLOWED
        assert device.sent[1::2] == [audit.CLOCK] * (len(device.sent) // 2)

    # An unreachable router keeps its switches. A readable one marks them missing.
    del network["192.0.2.65"]
    result, rows, _ = collect(monkeypatch, tmp_path / "2", network)
    assert result["status"] == "partial"
    assert rows["192.0.2.65"]["Serial number"] == "SERIAL00001"
    assert rows["192.0.2.66"]["Status"] == "Router not readable"
    network["192.0.2.65"] = Device(
        "RT-EAST", {**ROUTER, branches.ARP: "", branches.CDP: CDP}
    )
    result, rows, _ = collect(monkeypatch, tmp_path / "3", network)
    assert rows["192.0.2.66"]["Status"] == "Not found"
    assert rows["192.0.2.68"]["Status"] == "OK"
    assert result["metrics"]["not found"] == 1
