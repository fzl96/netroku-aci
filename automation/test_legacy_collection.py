"""Regression fixtures for the collector moved from netroku-cli."""

import json
from pathlib import Path

import pytest
from netmiko.utilities import get_structured_data_textfsm
from textfsm import clitable

import legacy_collector


def device():
    return legacy_collector.Device(
        site="HQ",
        hostname="edge-1",
        management_ip="10.10.0.11",
        device_type="cisco_ios",
        username="operator",
        password="fixture-password",
    )


def test_normalize_interfaces_keeps_physical_ports_and_exact_counters():
    rows = legacy_collector.normalize_interfaces([
        {
            "interface": "GigabitEthernet1/0/1", "description": "user",
            "link_status": "up", "protocol_status": "up", "mtu": "1500",
            "speed": "1000 Mb/s", "input_errors": "12",
            "output_errors": "7", "crc": "5", "ip_address": "",
            "prefix_length": "",
        },
        {"interface": "Vlan10", "link_status": "up"},
        {"interface": "Loopback0", "link_status": "up"},
        {"interface": "GigabitEthernet1/0/1.10", "link_status": "up"},
    ])
    assert rows == [{
        "name": "GigabitEthernet1/0/1", "description": "user",
        "ip_address": None, "prefix_length": None, "mtu": 1500,
        "speed": "1000 Mb/s", "admin_state": "up", "oper_state": "up",
        "input_errors": "12", "output_errors": "7", "crc_errors": "5",
    }]


def test_normalize_endpoints_flattens_mac_vlan_and_f5_enrichment():
    rows = legacy_collector.normalize_endpoints(
        interfaces=[{"interface": "GigabitEthernet1/0/1"}],
        macs=[{
            "destination_address": "0011.2233.4455",
            "destination_port": ["Gi1/0/1"], "vlan_id": "10", "type": "DYNAMIC",
        }],
        vlans=[{"vlan_id": "10", "vlan_name": "USERS"}],
        f5_lookup={"00:11:22:33:44:55": "10.10.10.25"},
    )
    assert rows == [{
        "mac": "00:11:22:33:44:55", "ip": "10.10.10.25",
        "interface": "GigabitEthernet1/0/1", "vlan": "10",
        "vlan_name": "USERS", "learning_type": "dynamic", "mac_flag": "",
    }]


def test_normalize_endpoints_ignores_logical_interfaces():
    rows = legacy_collector.normalize_endpoints(
        interfaces=[
            {"interface": "Nve1"},
            {"interface": "Vlan10"},
            {"interface": "Loopback0"},
            {"interface": "Tunnel1"},
            {"interface": "GigabitEthernet1/0/1.10"},
            {"interface": "GigabitEthernet1/0/1"},
        ],
        macs=[
            {"destination_address": "0011.2233.4401", "destination_port": ["Nve1"]},
            {"destination_address": "0011.2233.4402", "destination_port": ["Vlan10"]},
            {"destination_address": "0011.2233.4403", "destination_port": ["Loopback0"]},
            {"destination_address": "0011.2233.4404", "destination_port": ["Tunnel1"]},
            {"destination_address": "0011.2233.4405", "destination_port": ["Gi1/0/1.10"]},
            {"destination_address": "0011.2233.4406", "destination_port": ["Gi1/0/1"]},
        ],
        vlans=[],
        f5_lookup={},
    )

    assert [row["interface"] for row in rows] == ["GigabitEthernet1/0/1"]


def test_normalize_endpoints_matches_management_and_serial_aliases():
    rows = legacy_collector.normalize_endpoints(
        interfaces=[{"interface": "Management0"}, {"interface": "Serial0/0/0"}],
        macs=[
            {"destination_address": "0011.2233.4455", "destination_port": ["Mgmt0"]},
            {"destination_address": "0066.7788.99aa", "destination_port": ["Se0/0/0"]},
        ],
        vlans=[],
        f5_lookup={},
    )

    assert {row["interface"] for row in rows} == {"Management0", "Serial0/0/0"}


def test_normalize_endpoints_prefers_star_over_peer_link_plus_for_duplicates():
    rows = legacy_collector.normalize_endpoints(
        interfaces=[
            {"interface": "GigabitEthernet1/0/1"},
            {"interface": "GigabitEthernet1/0/2"},
        ],
        macs=[
            {
                "destination_address": "0011.2233.4455",
                "destination_port": ["Gi1/0/1"],
                "type": "DYNAMIC",
                "flags": "*",
            },
            {
                "destination_address": "0011.2233.4455",
                "destination_port": ["Gi1/0/2"],
                "type": "DYNAMIC",
                "flags": "+",
            },
        ],
        vlans=[],
        f5_lookup={"00:11:22:33:44:55": "10.10.10.25"},
    )

    assert rows == [{
        "mac": "00:11:22:33:44:55",
        "ip": "10.10.10.25",
        "interface": "GigabitEthernet1/0/1",
        "vlan": "",
        "vlan_name": "",
        "learning_type": "dynamic",
        "mac_flag": "*",
    }]


def test_payload_builders_emit_contract_without_credentials():
    dev = device()
    common = {
        "run_id": "18d187a6-6509-40bd-b246-cc3798780efa",
        "collected_at": "2026-07-21T14:30:00+07:00",
    }
    health = legacy_collector.build_health_payload(
        dev, **common,
        metadata={"vendor": "Cisco", "model": "C9300", "software_version": "17.9"},
        health={"cpu_percent": 10.0, "fan_statuses": ["OK"], "psu_statuses": ["OK"]},
        logs=[],
    )
    interfaces = legacy_collector.build_interface_payload(dev, **common, interfaces=[])
    endpoints = legacy_collector.build_endpoint_payload(dev, **common, endpoints=[])

    for payload in (health, interfaces, endpoints):
        assert payload["schema_version"] == 1
        assert payload["complete"] is True
        serialized = json.dumps(payload)
        assert "username" not in serialized
        assert "password" not in serialized
        assert "secret" not in serialized


class EnvironmentConnection:
    def __init__(self, output):
        self.output = output

    def send_command(self, command):
        if command == "show environment":
            return self.output
        return "% Invalid input"


def test_collect_environment_parses_healthy_nxos_tables():
    output = """Power Supply:
Supply Model Output Capacity Status
1 N2200-PAC-400W 396 W 400 W Ok

Fan:
Fan Model Hw Direction Status
Fan1 N2K-C2248-FAN 1.0 front-to-back Ok"""

    result = legacy_collector._collect_environment(EnvironmentConnection(output))

    assert result["fan_statuses"] == ["OK"]
    assert result["psu_statuses"] == ["OK"]


def test_collect_environment_marks_nxos_component_failure_bad():
    output = """Power Supply:
Supply Model Output Capacity Status
1 N2200-PAC-400W 0 W 400 W Fail

Fan:
Fan Model Hw Direction Status
Fan1 N2K-C2248-FAN 1.0 front-to-back Fault"""

    result = legacy_collector._collect_environment(EnvironmentConnection(output))

    assert result["fan_statuses"] == ["Bad"]
    assert result["psu_statuses"] == ["Bad"]


def test_collect_environment_preserves_healthy_and_absent_redundant_components():
    output = """Power Supply:
Supply Model Output Capacity Status
1 N2200-PAC-400W 396 W 400 W Ok
2 -- 0 W 400 W Not Present

Fan:
Fan Model Hw Direction Status
Fan1 N2K-C2248-FAN 1.0 front-to-back Good
Fan2 -- -- front-to-back Not Present"""

    result = legacy_collector._collect_environment(EnvironmentConnection(output))

    assert result["fan_statuses"] == ["OK", "NOT PRESENT"]
    assert result["psu_statuses"] == ["OK", "NOT PRESENT"]


def test_collect_environment_keeps_established_legacy_health_formats():
    output = """Fantray: Good
FAN PS-1 is NOT PRESENT
Power Supply 1 Status: Normal
RPS is NOT PRESENT"""

    result = legacy_collector._collect_environment(EnvironmentConnection(output))

    assert result["fan_statuses"] == ["OK", "NOT PRESENT"]
    assert result["psu_statuses"] == ["OK", "NOT PRESENT"]


def test_collect_environment_gives_component_failures_precedence():
    output = """Power Supply:
Supply Model Output Capacity Status
1 N2200-PAC-400W 396 W 400 W Ok
2 N2200-PAC-400W 0 W 400 W Warning

Fan:
Fan Model Hw Direction Status
Fan1 N2K-C2248-FAN 1.0 front-to-back Good
Fan2 N2K-C2248-FAN 1.0 front-to-back Failed"""

    result = legacy_collector._collect_environment(EnvironmentConnection(output))

    assert result["fan_statuses"] == ["Bad"]
    assert result["psu_statuses"] == ["Bad"]


def test_collect_environment_does_not_treat_healthy_fail_labels_as_failures():
    output = """fan-fail: OK
power-supply 1 power-output-fail: OK"""

    result = legacy_collector._collect_environment(EnvironmentConnection(output))

    assert result["fan_statuses"] == ["OK"]
    assert result["psu_statuses"] == ["OK"]


def test_collect_environment_leaves_unknown_statuses_unreported():
    output = """Power Supply:
Supply Model Output Capacity Status
1 N2200-PAC-400W 396 W 400 W Unknown

Fan:
Fan Model Hw Direction Status
Fan1 N2K-C2248-FAN 1.0 front-to-back Unknown"""

    result = legacy_collector._collect_environment(EnvironmentConnection(output))

    assert result["fan_statuses"] == []
    assert result["psu_statuses"] == []


def test_metadata_from_version_reads_nxos_platform_as_model():
    row = {
        "uptime": "12 day(s), 3 hour(s), 4 minute(s), 5 second(s)",
        "os": "9.3(8)", "platform": "C93180YC-EX",
        "hostname": "N9K-JKT-01", "serial": "FDO1234ABCD",
    }

    result = legacy_collector._metadata_from_version(row)

    assert result["model"] == "C93180YC-EX"
    assert result["serial_number"] == "FDO1234ABCD"
    assert result["software_version"] == "9.3(8)"


class FakeConnection:
    def __init__(self, unparsed_interfaces=False):
        self.commands = []
        self.disconnected = False
        self.unparsed_interfaces = unparsed_interfaces

    def send_command(self, command, **_kwargs):
        self.commands.append(command)
        if command == "show version":
            return [{
                "hostname": "SW-JKT-01", "version": "17.9.4",
                "uptime": "1 day", "hardware": ["C9300-48P"],
                "serial": ["FCW1234"],
            }]
        if command == "show interface":
            if self.unparsed_interfaces:
                return "raw interface output"
            return [{
                "interface": "GigabitEthernet1/0/1", "description": "user",
                "link_status": "up", "protocol_status": "up", "mtu": "1500",
                "speed": "1000 Mb/s", "input_errors": "1",
                "output_errors": "2", "crc": "0",
            }]
        if command == "show proc cpu":
            return "CPU utilization for five seconds: 5%; one minute: 4%; five minutes: 3%"
        if command == "show proc mem sort":
            return "Processor Pool Total: 1000 Used: 250 Free: 750"
        if command == "dir | sec free":
            return "1000 bytes total (800 bytes free)"
        if command == "show environment all":
            return "System Temperature Value: 35 Degree Celsius\nFAN is OK\nPOWER is OK"
        if command.startswith("show environment") or command.startswith("show env"):
            return "% Invalid input"
        if command == "show mac address-table":
            return [{
                "destination_address": "0011.2233.4455",
                "destination_port": ["Gi1/0/1"], "vlan_id": "10", "type": "DYNAMIC",
            }]
        if command == "show vlan brief":
            return [{"vlan_id": "10", "vlan_name": "USERS"}]
        if command == "show interface switchport":
            return [{"interface": "Gi1/0/1", "mode": "access", "access_vlan": "10"}]
        return ""

    def disconnect(self):
        self.disconnected = True


def test_collect_all_uses_one_connection_and_builds_three_payloads():
    connection = FakeConnection()
    connections = []

    def connector(**params):
        connections.append(params)
        return connection

    result = legacy_collector.collect_device_work(
        legacy_collector.DeviceWork(device(), monitor=True, endpoint=True),
        {"00:11:22:33:44:55": "10.10.10.25"},
        "18d187a6-6509-40bd-b246-cc3798780efa",
        "2026-07-21T14:30:00+07:00",
        connector=connector,
    )

    assert len(connections) == 1
    assert connections[0]["host"] == "10.10.0.11"
    assert connections[0]["device_type"] == "cisco_ios"
    assert connection.disconnected is True
    assert set(result.payloads) == {"health", "interfaces", "endpoints"}
    assert connection.commands.count("show interface") == 1
    assert "show interface switchport" not in connection.commands
    assert result.payloads["endpoints"]["endpoints"][0]["ip"] == "10.10.10.25"


def test_collect_suppresses_only_features_that_require_unparsed_interfaces():
    connection = FakeConnection(unparsed_interfaces=True)
    result = legacy_collector.collect_device_work(
        legacy_collector.DeviceWork(device(), monitor=True, endpoint=True),
        {},
        "18d187a6-6509-40bd-b246-cc3798780efa",
        "2026-07-21T14:30:00+07:00",
        connector=lambda **_params: connection,
    )
    assert set(result.payloads) == {"health"}
    assert {failure.feature for failure in result.failures} == {"interfaces", "endpoints"}
    assert connection.disconnected is True


def test_interface_command_failure_does_not_block_health_collection():
    class InterfaceFailureConnection(FakeConnection):
        def send_command(self, command, **kwargs):
            if command == "show interface":
                raise TimeoutError("interface timeout")
            return super().send_command(command, **kwargs)

    connection = InterfaceFailureConnection()
    result = legacy_collector.collect_device_work(
        legacy_collector.DeviceWork(device(), monitor=True, endpoint=False),
        {},
        "18d187a6-6509-40bd-b246-cc3798780efa",
        "2026-07-21T14:30:00+07:00",
        connector=lambda **_params: connection,
    )
    assert set(result.payloads) == {"health"}
    assert {failure.feature for failure in result.failures} == {"interfaces"}


@pytest.mark.parametrize("platform", ["cisco_ios", "cisco_nxos"])
@pytest.mark.parametrize("command", ["show interface", "show version", "show mac address-table", "show vlan brief"])
def test_bundled_templates_match_collector_commands(platform, command):
    table = clitable.CliTable("index", str(Path(__file__).with_name("legacy_templates")))
    row = table.index.GetRowMatch({"Platform": platform, "Command": command})
    assert row
    assert (Path(__file__).with_name("legacy_templates") / table.index.index[row]["Template"]).is_file()


def test_ios_xe_uses_the_bundled_ios_mac_template(monkeypatch):
    monkeypatch.setenv("NET_TEXTFSM", str(Path(__file__).with_name("legacy_templates")))
    output = (
        "Vlan    Mac Address       Type        Ports\n"
        "  10    0011.2233.4455    DYNAMIC     Gi1/0/1\n"
    )
    rows = get_structured_data_textfsm(output, platform="cisco_xe", command="show mac address-table")
    assert rows == [{
        "destination_address": "0011.2233.4455",
        "destination_port": ["Gi1/0/1"],
        "type": "DYNAMIC",
        "vlan_id": "10",
    }]
