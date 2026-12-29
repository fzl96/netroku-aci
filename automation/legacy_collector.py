"""Cisco legacy collection and payload normalization from netroku-cli."""

import re
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Sequence

from netmiko import ConnectHandler


@dataclass(frozen=True)
class Device:
    site: str
    hostname: str
    management_ip: str
    device_type: str
    username: str = field(repr=False)
    password: str = field(repr=False)


@dataclass(frozen=True)
class DeviceWork:
    device: Device
    monitor: bool
    endpoint: bool

    @property
    def features(self) -> list[str]:
        return (["health", "interfaces"] if self.monitor else []) + (
            ["endpoints"] if self.endpoint else []
        )


@dataclass(frozen=True)
class FeatureFailure:
    feature: str
    reason: str


@dataclass
class DeviceResult:
    payloads: Dict[str, Dict[str, Any]]
    failures: List[FeatureFailure]


def normalize_mac(value: Any) -> str:
    compact = re.sub(r"[^0-9a-fA-F]", "", str(value or ""))
    if len(compact) != 12:
        return ""
    compact = compact.lower()
    return ":".join(compact[index : index + 2] for index in range(0, 12, 2))


def _integer_or_none(value: Any) -> Optional[int]:
    try:
        text = str(value).strip()
        return int(text) if text else None
    except (TypeError, ValueError):
        return None


def _counter(value: Any) -> str:
    text = str(value if value is not None else "").strip()
    return text if text.isdigit() else "0"


def _physical_interface(name: str) -> bool:
    lowered = name.strip().lower()
    return not (
        not lowered
        or "nve" in lowered
        or lowered.startswith("vlan")
        or "." in lowered
        or lowered.startswith("tunnel")
        or lowered.startswith("loopback")
    )


def normalize_interfaces(parsed: Any) -> List[Dict[str, Any]]:
    if not isinstance(parsed, list):
        return []
    result: List[Dict[str, Any]] = []
    for row in parsed:
        if not isinstance(row, dict):
            continue
        name = str(row.get("interface", "")).strip()
        if not _physical_interface(name):
            continue
        if row.get("admin_state") not in (None, ""):
            admin_state = str(row.get("admin_state", ""))
            oper_state = str(row.get("link_status", ""))
        else:
            admin_state = str(row.get("link_status", ""))
            oper_state = str(row.get("protocol_status") or row.get("link_status", ""))
        result.append(
            {
                "name": name,
                "description": str(row.get("description", "")),
                "ip_address": str(row.get("ip_address", "")).strip() or None,
                "prefix_length": _integer_or_none(row.get("prefix_length")),
                "mtu": _integer_or_none(row.get("mtu")),
                "speed": str(row.get("speed", "")),
                "admin_state": admin_state,
                "oper_state": oper_state,
                "input_errors": _counter(row.get("input_errors")),
                "output_errors": _counter(row.get("output_errors")),
                "crc_errors": _counter(row.get("crc")),
            }
        )
    return sorted(result, key=lambda item: item["name"].lower())


_SHORT_NAMES = (
    ("HundredGigE", "Hu"),
    ("FortyGigabitEthernet", "Fo"),
    ("TwentyFiveGigE", "Twe"),
    ("TwoGigabitEthernet", "TwoGi"),
    ("FiveGigabitEthernet", "FiveGi"),
    ("GigabitEthernet", "Gi"),
    ("TenGigabitEthernet", "Te"),
    ("FastEthernet", "Fa"),
    ("Ethernet", "Eth"),
    ("Management", "Mgmt"),
    ("Serial", "Se"),
    ("Port-channel", "Po"),
    ("port-channel", "Po"),
)


def short_interface(name: str) -> str:
    for long_name, short_name in _SHORT_NAMES:
        if name.startswith(long_name):
            return short_name + name[len(long_name) :]
    return name


def _ports(value: Any) -> Iterable[str]:
    if isinstance(value, list):
        return (str(item).strip() for item in value if str(item).strip())
    if isinstance(value, str):
        return (item.strip() for item in value.split(",") if item.strip())
    return ()


def _mac_flag_priority(value: str) -> int:
    if value == "*":
        return 3
    if value == "+":
        return 2
    return 1 if value else 0


def normalize_endpoints(
    interfaces: Any,
    macs: Any,
    vlans: Any,
    f5_lookup: Mapping[str, str],
) -> List[Dict[str, Any]]:
    if not isinstance(interfaces, list) or not isinstance(macs, list):
        return []
    interface_names: Dict[str, str] = {}
    for row in interfaces:
        if not isinstance(row, dict):
            continue
        name = str(row.get("interface", "")).strip()
        if _physical_interface(name):
            interface_names[short_interface(name)] = name
    vlan_names = {
        str(row.get("vlan_id", "")): str(row.get("vlan_name", ""))
        for row in (vlans if isinstance(vlans, list) else [])
        if isinstance(row, dict)
    }
    deduped: Dict[str, Dict[str, Any]] = {}
    for row in macs:
        if not isinstance(row, dict):
            continue
        mac = normalize_mac(row.get("mac_address") or row.get("destination_address"))
        if not mac:
            continue
        vlan = str(row.get("vlan") or row.get("vlan_id") or "")
        learning_type = str(row.get("type") or "").strip().lower()
        mac_flag = str(row.get("flags") or "").strip()
        port_value = row.get("ports") or row.get("destination_port") or []
        for port in _ports(port_value):
            clean_port = port.split("(", 1)[0]
            full_name = interface_names.get(clean_port)
            if not full_name:
                continue
            endpoint = {
                "mac": mac,
                "ip": f5_lookup.get(mac),
                "interface": full_name,
                "vlan": vlan,
                "vlan_name": vlan_names.get(vlan, ""),
                "learning_type": learning_type,
                "mac_flag": mac_flag,
            }
            key = "{}|{}".format(mac, endpoint["ip"] or "")
            current = deduped.get(key)
            if current is None or _mac_flag_priority(mac_flag) >= _mac_flag_priority(
                str(current.get("mac_flag", ""))
            ):
                deduped[key] = endpoint
    return sorted(
        deduped.values(),
        key=lambda item: (item["mac"], item["ip"] or "", item["interface"].lower()),
    )


def _device_payload(device: Device, metadata: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    result: Dict[str, Any] = {
        "site": device.site,
        "hostname": device.hostname,
        "management_ip": device.management_ip,
        "device_type": device.device_type,
    }
    allowed = ("vendor", "model", "serial_number", "software_version", "location")
    for key in allowed:
        value = (metadata or {}).get(key)
        if value not in (None, ""):
            result[key] = value
    return result


def _envelope(device: Device, run_id: str, collected_at: str, metadata=None) -> Dict[str, Any]:
    return {
        "schema_version": 1,
        "run_id": run_id,
        "collected_at": collected_at,
        "complete": True,
        "device": _device_payload(device, metadata),
    }


def build_health_payload(
    device: Device,
    run_id: str,
    collected_at: str,
    metadata: Mapping[str, Any],
    health: Mapping[str, Any],
    logs: Sequence[Mapping[str, Any]],
) -> Dict[str, Any]:
    return {**_envelope(device, run_id, collected_at, metadata), "health": dict(health), "logs": list(logs)}


def build_interface_payload(
    device: Device, run_id: str, collected_at: str, interfaces: Sequence[Mapping[str, Any]]
) -> Dict[str, Any]:
    return {**_envelope(device, run_id, collected_at), "interfaces": list(interfaces)}


def build_endpoint_payload(
    device: Device, run_id: str, collected_at: str, endpoints: Sequence[Mapping[str, Any]]
) -> Dict[str, Any]:
    return {**_envelope(device, run_id, collected_at), "endpoints": list(endpoints)}


def _first_parsed_row(value: Any) -> Optional[Mapping[str, Any]]:
    if isinstance(value, list) and value and isinstance(value[0], dict):
        return value[0]
    return None


def _collect_resources(connection: Any, device_type: str) -> Dict[str, Optional[float]]:
    cpu: Optional[float] = None
    memory: Optional[float] = None
    storage: Optional[float] = None
    if "nxos" in device_type.lower():
        resources = str(connection.send_command("show system resources"))
        directory = str(connection.send_command("dir | in bytes"))
        match = re.search(
            r"CPU\s+states\s*:\s*([\d.]+)%\s+user,\s*([\d.]+)%\s+kernel",
            resources,
        )
        if match:
            cpu = float(match.group(1)) + float(match.group(2))
        match = re.search(r"Memory usage:\s+(\d+)K\s+total,\s+(\d+)K\s+used", resources)
        if match and int(match.group(1)):
            memory = int(match.group(2)) / int(match.group(1)) * 100
        used = re.search(r"(\d+)\s+bytes\s+used", directory)
        total = re.search(r"(\d+)\s+bytes\s+total", directory)
        if used and total and int(total.group(1)):
            storage = int(used.group(1)) / int(total.group(1)) * 100
    else:
        cpu_text = str(connection.send_command("show proc cpu"))
        memory_text = str(connection.send_command("show proc mem sort"))
        directory = str(connection.send_command("dir | sec free"))
        match = re.search(r"five minutes:\s*([\d.]+)%", cpu_text)
        if match:
            cpu = float(match.group(1))
        match = re.search(r"Processor Pool Total:\s*(\d+)\s+Used:\s*(\d+)", memory_text)
        if match and int(match.group(1)):
            memory = int(match.group(2)) / int(match.group(1)) * 100
        match = re.search(r"(\d+)\s+bytes\s+total\s+\((\d+)\s+bytes\s+free\)", directory)
        if match and int(match.group(1)):
            storage = (int(match.group(1)) - int(match.group(2))) / int(match.group(1)) * 100
    return {
        "cpu_percent": round(cpu, 2) if cpu is not None else None,
        "memory_percent": round(memory, 2) if memory is not None else None,
        "storage_percent": round(storage, 2) if storage is not None else None,
    }


_ENVIRONMENT_SECTION = re.compile(
    r"^\s*(Power Supply|Fan|Temperature):\s*$", re.IGNORECASE
)
_COMPONENT_STATUS = re.compile(
    r"\b(NOT\s+PRESENT|NOT_PRESENT|NOTPRESENT|OK|GOOD|NORMAL|BAD|"
    r"FAIL(?:ED)?|FAULTY?|WARNING)\s*$",
    re.IGNORECASE,
)


def _reduce_statuses(statuses: Iterable[Any]) -> List[str]:
    normalized: List[str] = []
    for status in statuses:
        value = re.sub(r"[\s_]+", " ", str(status or "").strip().upper())
        if value in ("OK", "GOOD", "NORMAL"):
            normalized.append("OK")
        elif value in ("BAD", "FAIL", "FAILED", "FAULT", "FAULTY", "WARNING"):
            normalized.append("Bad")
        elif value in ("NOT PRESENT", "NOTPRESENT"):
            normalized.append("NOT PRESENT")

    if "Bad" in normalized:
        return ["Bad"]

    result: List[str] = []
    for value in ("OK", "NOT PRESENT"):
        if value in normalized:
            result.append(value)
    return result


def _extract_table_statuses(text: str, section: str) -> List[str]:
    target = section.upper()
    active = False
    saw_component = False
    statuses: List[str] = []
    if target == "FAN":
        component = re.compile(r"^(?:Fan\S*|Chassis-\d+|PS-\d+)\s+", re.IGNORECASE)
    else:
        component = re.compile(r"^(?:\d+|PS\d+)\s+", re.IGNORECASE)

    for raw_line in text.splitlines():
        line = raw_line.strip()
        heading = _ENVIRONMENT_SECTION.match(line)
        if heading:
            active = heading.group(1).upper() == target
            saw_component = False
            continue
        if not active:
            continue
        if not line:
            if saw_component:
                active = False
            continue
        if not component.match(line):
            continue
        match = _COMPONENT_STATUS.search(line)
        if match:
            statuses.append(match.group(1))
            saw_component = True
    return statuses


def _extract_fan_statuses(text: str) -> List[str]:
    statuses = _extract_table_statuses(text, "Fan")

    for token in re.findall(
        r"^\s*(?:Chassis-\d+|PS-\d+)\s+\S+\s+\S+\s+"
        r"(OK|FAIL|NOT\s+PRESENT)\s*$",
        text,
        re.MULTILINE | re.IGNORECASE,
    ):
        statuses.append(token)
    if re.search(r"\bFAN\s+is\s+OK\b", text, re.IGNORECASE):
        statuses.append("OK")
    match = re.search(r"Fantray\s*:\s*(Good|Bad)", text, re.IGNORECASE)
    if match:
        statuses.append(match.group(1))
    statuses.extend(
        re.findall(
            r"FAN\s+PS-\d+\s+is\s+(OK|FAIL|NOT\s+PRESENT)",
            text,
            re.IGNORECASE,
        )
    )
    statuses.extend(
        re.findall(
            r"^\s*\d+\s+\d+\s+\d+\s+(OK|FAIL)",
            text,
            re.MULTILINE | re.IGNORECASE,
        )
    )
    statuses.extend(
        re.findall(
            r"PS\d\s+FAN\s+\d+\s+(GOOD|BAD|NOT\s+PRESENT)",
            text,
            re.IGNORECASE,
        )
    )
    statuses.extend(
        re.findall(
            r"Switch\s+\d+\s+FAN\s+\d+\s+is\s+(OK|NOT\s+PRESENT)",
            text,
            re.IGNORECASE,
        )
    )
    statuses.extend(re.findall(r"Fan\d.*?\s+(Ok|Fail)\b", text, re.IGNORECASE))
    statuses.extend(re.findall(r"fan-fail:\s+(OK|FAIL)", text, re.IGNORECASE))
    statuses.extend(
        re.findall(
            r"RPM:\s+fan\d+\s+\S+\s+(Normal|Warning|Fault)",
            text,
            re.IGNORECASE,
        )
    )
    match = re.search(r"System Fan\s+(OK|Faulty|Fail)", text, re.IGNORECASE)
    if match:
        statuses.append(match.group(1))
    statuses.extend(
        re.findall(r"Fan\s+\d+\s+(OK|Fail|Faulty)", text, re.IGNORECASE)
    )
    if re.search(r"\bFC FAN\d.*?Celsius\b", text, re.IGNORECASE):
        statuses.append("OK")
    return _reduce_statuses(statuses)


def _extract_psu_statuses(text: str) -> List[str]:
    statuses = _extract_table_statuses(text, "Power Supply")

    if "SW  PID" in text:
        for line in text.splitlines():
            if not re.search(r"PWR|PSU|Built-in", line, re.IGNORECASE):
                continue
            match = re.search(r"\b(Good|OK|Bad|Warning)\b", line, re.IGNORECASE)
            if match:
                statuses.append(match.group(1))
    statuses.extend(
        re.findall(
            r"P:\s+(?:In\s+)?pwr\s+\S+\s+(Normal|Warning|Fault)",
            text,
            re.IGNORECASE,
        )
    )
    if re.search(r"\b(?:POWER|PSU)\s+is\s+OK\b", text, re.IGNORECASE):
        statuses.append("OK")
    if re.search(r"\bRPS\s+is\s+NOT\s+PRESENT\b", text, re.IGNORECASE):
        statuses.append("NOT PRESENT")
    if re.search(r"SW\s+PID.*Sys Pwr", text, re.IGNORECASE) and re.search(
        r"\bGood\b", text, re.IGNORECASE
    ):
        statuses.append("OK")
    if "Chassis Type : WS-C4507R-E" in text and "Power" in text and "Model No" in text:
        statuses.extend(
            re.findall(
                r"^PS\d+\s+\S+\s+.+?\s+(good|bad)\s*$",
                text,
                re.MULTILINE | re.IGNORECASE,
            )
        )
    statuses.extend(
        re.findall(
            r"power-supply\s+\d+\s+power-output-fail:\s+(OK|FAIL)",
            text,
            re.IGNORECASE,
        )
    )
    statuses.extend(
        re.findall(
            r"Power Supply .* Status:\s+(Normal|Fault|Bad)",
            text,
            re.IGNORECASE,
        )
    )
    statuses.extend(
        re.findall(
            r"^PS\d+\s+\S+\s+\S+\s+\S+\s+(good|bad)\s*$",
            text,
            re.MULTILINE | re.IGNORECASE,
        )
    )
    if re.search(r"(?:Vin|Vout).*?Normal", text, re.IGNORECASE):
        statuses.append("OK")
    if re.search(r"Main Power Supply is AC", text, re.IGNORECASE):
        statuses.append("OK")
    return _reduce_statuses(statuses)


def _collect_environment(connection: Any) -> Dict[str, Any]:
    chunks: List[str] = []
    for command in (
        "show environment all",
        "show environment",
        "show env all",
        "show env",
        "show environment power",
        "show environment fan",
    ):
        try:
            output = str(connection.send_command(command))
        except Exception:
            continue
        if output and "Invalid input" not in output:
            chunks.append(output)
    text = "\n".join(chunks)
    temperature = None
    for pattern in (
        r"System Temperature Value:\s*(\d+)\s*Degree\s+Celsius",
        r"System Temperature:\s*(\d+)\s*Celsius",
        r"SYSTEM\s+OUTLET\s+\d+\s+\S+\s+(\d+)\s+Celsius",
        r"Exhaust(?:\s+Left)?\s+temperature:\s+(\d+)\s+Celsius",
    ):
        match = re.search(pattern, text, re.IGNORECASE)
        if match:
            candidate = int(match.group(1))
            if 1 <= candidate <= 120:
                temperature = candidate
                break
    fan_statuses = _extract_fan_statuses(text)
    psu_statuses = _extract_psu_statuses(text)
    return {
        "temperature_celsius": temperature,
        "fan_statuses": fan_statuses,
        "psu_statuses": psu_statuses,
    }


def _metadata_from_version(row: Mapping[str, Any]) -> Dict[str, Any]:
    hardware = row.get("hardware") or row.get("model") or row.get("platform") or ""
    serial = row.get("serial") or row.get("serial_number") or ""
    if isinstance(hardware, list):
        hardware = hardware[0] if hardware else ""
    if isinstance(serial, list):
        serial = serial[0] if serial else ""
    return {
        "vendor": "Cisco",
        "model": str(hardware),
        "serial_number": str(serial),
        "software_version": str(row.get("version") or row.get("os") or ""),
    }


def _connection_params(device: Device) -> Dict[str, Any]:
    return {
        "device_type": device.device_type,
        "host": device.management_ip,
        "username": device.username,
        "password": device.password,
        "secret": device.password,
        "fast_cli": False,
        "timeout": 30,
        "session_timeout": 60,
    }


def collect_device_work(
    work: DeviceWork,
    f5_lookup: Mapping[str, str],
    run_id: str,
    collected_at: str,
    connector: Callable[..., Any] = ConnectHandler,
) -> DeviceResult:
    payloads: Dict[str, Dict[str, Any]] = {}
    failures: List[FeatureFailure] = []
    connection = None
    try:
        connection = connector(**_connection_params(work.device))
        if hasattr(connection, "enable"):
            connection.enable()

        try:
            parsed_interfaces = connection.send_command(
                "show interface", use_textfsm=True, read_timeout=300, delay_factor=4
            )
        except Exception:
            parsed_interfaces = None
        interface_complete = isinstance(parsed_interfaces, list)

        if work.monitor:
            try:
                version_row = _first_parsed_row(
                    connection.send_command("show version", use_textfsm=True)
                )
                if version_row is None:
                    raise ValueError("show version did not return parsed data")
                resources = _collect_resources(connection, work.device.device_type)
                environment = _collect_environment(connection)
                health = {
                    "uptime": str(version_row.get("uptime", "")),
                    **resources,
                    **environment,
                }
                payloads["health"] = build_health_payload(
                    work.device,
                    run_id,
                    collected_at,
                    _metadata_from_version(version_row),
                    health,
                    [],
                )
            except Exception:
                failures.append(FeatureFailure("health", "collect"))

            if interface_complete:
                payloads["interfaces"] = build_interface_payload(
                    work.device,
                    run_id,
                    collected_at,
                    normalize_interfaces(parsed_interfaces),
                )
            else:
                failures.append(
                    FeatureFailure("interfaces", "collect")
                )

        if work.endpoint:
            try:
                if not interface_complete:
                    raise ValueError("show interface did not return parsed data")
                macs = connection.send_command("show mac address-table", use_textfsm=True)
                vlans = connection.send_command("show vlan brief", use_textfsm=True)
                if not isinstance(vlans, list):
                    vlans = connection.send_command("show vlan", use_textfsm=True)
                if not all(isinstance(value, list) for value in (macs, vlans)):
                    raise ValueError("endpoint commands did not return parsed data")
                payloads["endpoints"] = build_endpoint_payload(
                    work.device,
                    run_id,
                    collected_at,
                    normalize_endpoints(parsed_interfaces, macs, vlans, f5_lookup),
                )
            except Exception:
                failures.append(FeatureFailure("endpoints", "collect"))
        return DeviceResult(payloads, failures)
    except Exception:
        failures.extend(FeatureFailure(feature, "connect") for feature in work.features)
        return DeviceResult(payloads, failures)
    finally:
        if connection is not None:
            try:
                connection.disconnect()
            except Exception:
                pass
