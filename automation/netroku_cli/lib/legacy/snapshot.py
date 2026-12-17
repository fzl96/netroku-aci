from __future__ import annotations

import os
import re
from datetime import datetime
from openpyxl import Workbook
from openpyxl.styles import Alignment
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet
from rich.console import Console
from concurrent.futures import ThreadPoolExecutor, as_completed
from netroku_cli.lib.legacy.utils import (
    show_version,
    show_resources,
    show_interface,
    show_mac_address_table,
    show_ip_route,
    show_arp,
    show_logg,
)
from netroku_cli.core.connection import get_connection
from netroku_cli.lib.utils import write_json_file

console = Console()

def extract_temperature(text: str):
    """Best-effort temperature extraction from various Cisco outputs.

    Returns:
        int     -> temperature in Celsius
        "OK"    -> if only status without explicit value is available
        None    -> if nothing can be parsed
    """

    # Helper untuk menyaring angka suhu tidak masuk akal
    def _san(v):
        try:
            x = int(v)
        except Exception:
            return None
        return x if 1 <= x <= 120 else None  # buang 0 dan nilai liar

    # --- 1) Khusus C9300: SYSTEM OUTLET/INLET/HOTSPOT (ambil OUTLET dulu) ---
    m = re.search(r"SYSTEM\s+OUTLET\s+\d+\s+\S+\s+(\d+)\s+Celsius", text, re.IGNORECASE)
    if m:
        v = _san(m.group(1))
        if v is not None:
            return v

    m = re.search(
        r"SYSTEM\s+HOTSPOT\s+\d+\s+\S+\s+(\d+)\s+Celsius", text, re.IGNORECASE
    )
    if m:
        v = _san(m.group(1))
        if v is not None:
            return v

    m = re.search(r"SYSTEM\s+INLET\s+\d+\s+\S+\s+(\d+)\s+Celsius", text, re.IGNORECASE)
    if m:
        v = _san(m.group(1))
        if v is not None:
            return v

    # --- 2) Nilai eksplisit umum (IOS-XE/C3850, dsb) ---
    for pat in [
        r"System Temperature Value:\s*(\d+)\s*Degree\s+Celsius",
        r"Inlet Temperature Value:\s*(\d+)\s*Degree\s+Celsius",
        r"System Temperature:\s*(\d+)\s*Celsius",
        r"Air\s+outlet\s+(\d+)C",  # 4500/6500
        r"Chassis\s+Temperature\s*=\s*(\d+)",  # 4507
    ]:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            v = _san(m.group(1))
            if v is not None:
                return v

    # --- 3) Tabel sensor bergaya Nexus (CurTemp), prioritas BACK/Back ---
    m = re.search(r"\bBACK\s+\d+\s+\d+\s+(\d+)", text, re.IGNORECASE)
    if m:
        v = _san(m.group(1))
        if v is not None:
            return v

    # Variasi: "Back (D3)   70  46  28  Ok"
    m = re.search(r"\bBack(?:\s+\([^)]+\))?\s+\d+\s+\d+\s+(\d+)", text, re.IGNORECASE)
    if m:
        v = _san(m.group(1))
        if v is not None:
            return v

    # Jika ada OUTLET dalam tabel (ambil yang terbesar)
    arr = re.findall(r"\bOUTLET\s+\d+\s+\d+\s+(\d+)", text, re.IGNORECASE)
    arr = [_san(x) for x in arr]
    arr = [x for x in arr if x is not None]
    if arr:
        return max(arr)

    # --- 4) Nexus/N5K pola "Outlet ... 35 ok" ---
    m = re.search(r"Outlet.*?(\d+)\s+ok", text, re.IGNORECASE)
    if m:
        v = _san(m.group(1))
        if v is not None:
            return v

    # --- 5) SYSTEM TEMPERATURE STATUS (Exhaust/Exhaust Left) ---
    if "SYSTEM TEMPERATURE STATUS" in text:
        m = re.search(
            r"Exhaust(?:\s+Left)?\s+temperature:\s+(\d+)\s+Celsius",
            text,
            re.IGNORECASE,
        )
        if m:
            v = _san(m.group(1))
            if v is not None:
                return v

    # Fallback inlet ".... 31 Ok"
    m = re.search(r"Inlet.*?(\d+)\s+Ok", text, re.IGNORECASE)
    if m:
        v = _san(m.group(1))
        if v is not None:
            return v

    # --- 6) C8300 & generik: banyak baris "Temp: ... X Celsius" → rata-rata wajar ---
    arr = re.findall(r"\bTemp[:\s][^:\n]*?(\d+)\s+Celsius", text, re.IGNORECASE)
    arr = [_san(x) for x in arr]
    arr = [x for x in arr if x is not None]
    if arr:
        return sum(arr) // len(arr)

    # --- 7) Fallback 'TEMPERATURE is OK' jika hanya status tanpa angka ---
    if re.search(
        r"\bSYSTEM TEMPERATURE is OK\b|\bTEMPERATURE is OK\b", text, re.IGNORECASE
    ):
        return "OK"

    # Khusus IOS ISR (mis. CISCO1941/K9): SYSTEM TEMPERATURE STATUS
    m = re.search(
        r"Exhaust\s*Fan\s*temperature:\s*(\d+)\s*Celsius", text, re.IGNORECASE
    )
    if m:
        try:
            v = int(m.group(1))
            if 1 <= v <= 120:
                return v
        except Exception:
            pass

    return None

def _reduce_statuses(statuses):
    if not statuses:
        return None

    norm = []
    for s in statuses:
        if not s:
            continue
        su = str(s).strip().upper()
        if su in ("OK", "GOOD", "NORMAL"):
            norm.append("OK")
        elif su in ("BAD", "FAIL", "FAILED", "FAULT", "FAULTY", "WARNING"):
            norm.append("Bad")
        elif su in ("NOT PRESENT", "NOT_PRESENT", "NOTPRESENT"):
            norm.append("NOT PRESENT")
        else:
            norm.append(str(s).strip())

    if "Bad" in norm:
        return ["Bad"]

    has_ok = "OK" in norm
    has_np = "NOT PRESENT" in norm
    if has_ok and has_np:
        return ["OK", "NOT PRESENT"]
    if has_ok:
        return ["OK"]
    if has_np:
        return ["NOT PRESENT"]

    out = []
    for v in norm:
        if v not in out:
            out.append(v)
    return out

def extract_fan_status(text: str):
    statuses = []

    # --- Tambahan khusus N5K: blok tabel "Fan:" ---
    n5k_rows = re.findall(
        r"^\s*(?:Chassis-\d+|PS-\d+)\s+\S+\s+\S+\s+(ok|fail)\s*$",
        text,
        re.MULTILINE | re.IGNORECASE,
    )
    for tok in n5k_rows:
        statuses.append(tok)

    # Pola-pola umum
    if re.search(r"\bFAN\s+is\s+OK\b", text, re.IGNORECASE):
        statuses.append("OK")

    m = re.search(r"Fantray\s*:\s*(Good|Bad)", text, re.IGNORECASE)
    if m:
        statuses.append(m.group(1))

    for tok in re.findall(
        r"FAN\s+PS-\d+\s+is\s+(OK|FAIL|NOT PRESENT)", text, re.IGNORECASE
    ):
        statuses.append(tok)

    for tok in re.findall(
        r"^\s*\d+\s+\d+\s+\d+\s+(OK|FAIL)", text, re.MULTILINE | re.IGNORECASE
    ):
        statuses.append(tok)

    for tok in re.findall(
        r"PS\d\s+FAN\s+\d+\s+(GOOD|BAD|NOT PRESENT)", text, re.IGNORECASE
    ):
        statuses.append(tok)

    for tok in re.findall(
        r"Switch\s+\d+\s+FAN\s+\d+\s+is\s+(OK|NOT PRESENT)", text, re.IGNORECASE
    ):
        statuses.append(tok)

    # Nexus bebas: "Fan1(sys_fan1) ... Ok"
    for tok in re.findall(r"Fan\d.*?\s+(Ok|Fail)\b", text, re.IGNORECASE):
        statuses.append(tok)

    for tok in re.findall(r"fan-fail:\s+(OK|FAIL)", text, re.IGNORECASE):
        statuses.append(tok)

    for tok in re.findall(
        r"RPM:\s+fan\d+\s+\S+\s+(Normal|Warning|Fault)", text, re.IGNORECASE
    ):
        statuses.append(tok)

    m = re.search(r"System Fan\s+(OK|Faulty|Fail)", text, re.IGNORECASE)
    if m:
        statuses.append(m.group(1))

    for tok in re.findall(r"Fan\s+\d+\s+(OK|Fail|Faulty)", text, re.IGNORECASE):
        statuses.append(tok)

    if re.findall(r"\bFan\s+\d+\s+OK\b", text, re.IGNORECASE):
        statuses.append("OK")

    if re.findall(r"\bFC FAN\d.*?Celsius\b", text, re.IGNORECASE):
        statuses.append("OK")

    return _reduce_statuses(statuses)

def extract_psu_status(text: str):
    statuses = []

    # Tabel SW PID ... Good/OK/Bad/Warning
    if "SW  PID" in text:
        for line in text.splitlines():
            if re.search(r"PWR|PSU|Built-in", line, re.IGNORECASE):
                if re.search(r"Good|OK", line, re.IGNORECASE):
                    statuses.append("OK")
                elif re.search(r"Bad|WARNING", line, re.IGNORECASE):
                    statuses.append("Bad")

    # C8300 / C8200: "P: In pwr ... Normal/Warning/Fault"
    for tok in re.findall(
        r"P:\s+(?:In\s+)?pwr\s+\S+\s+(Normal|Warning|Fault)", text, re.IGNORECASE
    ):
        statuses.append(tok)

    # C2960: POWER, RPS
    if re.search(r"POWER\s+is\s+OK", text, re.IGNORECASE):
        statuses.append("OK")
    if re.search(r"RPS\s+is\s+NOT\s+PRESENT", text, re.IGNORECASE):
        statuses.append("NOT PRESENT")

    # C3750: Sys Pwr Good
    if re.search(r"SW\s+PID.*Sys Pwr", text, re.IGNORECASE) and "Good" in text:
        statuses.append("OK")

    # 4507R-E power table good/bad
    if "Chassis Type : WS-C4507R-E" in text and "Power" in text and "Model No" in text:
        for tok in re.findall(
            r"^PS\d+\s+\S+\s+.+?\s+(good|bad)",
            text,
            re.MULTILINE | re.IGNORECASE,
        ):
            statuses.append(tok)

    # 6509: "power-supply X power-output-fail: OK/FAIL"
    for tok in re.findall(
        r"power-supply \d+ power-output-fail:\s+(\S+)", text, re.IGNORECASE
    ):
        statuses.append(tok)

    # Nexus 5K: tabel "Power Supply: ... ok"
    for tok in re.findall(
        r"^\d+\s+\S+\s+\S+\s+\S+\s+\S+\s+(ok)",
        text,
        re.MULTILINE | re.IGNORECASE,
    ):
        statuses.append(tok)

    # "SYSTEM POWER SUPPLY STATUS"
    m = re.search(r"Power Supply .* Status:\s+(Normal|Fault|Bad)", text, re.IGNORECASE)
    if m:
        statuses.append(m.group(1))

    # Tabel PS\d ... good/bad
    for tok in re.findall(
        r"^PS\d+\s+\S+\s+\S+\s+\S+\s+(good|bad)",
        text,
        re.MULTILINE | re.IGNORECASE,
    ):
        statuses.append(tok)

    # Vin/Vout Normal → OK
    if re.findall(r"(?:Vin|Vout).*?Normal", text, re.IGNORECASE):
        statuses.append("OK")

    # Main Power Supply is AC → OK
    if re.search(r"Main Power Supply is AC", text, re.IGNORECASE):
        statuses.append("OK")

    return _reduce_statuses(statuses)

def extract_logs(text: str):
    logs = []
    for line in text.splitlines():
        line = line.strip()
        if not line: continue
        if re.search(r"%[A-Z0-9_]+-[0-5]-[A-Z0-9_]+:", line):
            logs.append(line)
    return logs

def _extract_timestamp(prefix: str):
    """Extract a timestamp from the text preceding a %FACILITY-SEV-MNEM marker.

    Handles all common Cisco timestamp formats:
    - IOS default:              ``Mar 21 10:15:30.123:``
    - IOS with year:            ``Mar 21 2026 10:15:30:``
    - IOS with timezone:        ``Mar 21 10:15:30.123 UTC:``
    - IOS with sequence number: ``000123: Mar 21 10:15:30.123:``
    - NX-OS default:            ``2026 Mar 21 10:15:30 switch``
    - Asterisk (NTP unsynced):  ``*Mar 21 10:15:30.123:``
    - Uptime only:              ``7:04:`` or ``00:01:23:``
    """
    # Strip leading asterisk (NTP not synchronised) and sequence numbers
    s = prefix.strip().lstrip("*").strip()
    s = re.sub(r"^\d+:\s+", "", s)
    # Remove trailing colons / whitespace
    s = s.strip().rstrip(":").strip()
    if not s:
        return None

    # NX-OS: ``2026 Mar 21 10:15:30 switch``
    m = re.match(
        r"(\d{4}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2})",
        s,
    )
    if m:
        return m.group(1)

    # IOS with year: ``Mar 21 2026 10:15:30``
    m = re.match(
        r"([A-Z][a-z]{2}\s+\d{1,2}\s+\d{4}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?)",
        s,
    )
    if m:
        return m.group(1)

    # IOS with optional milliseconds and optional timezone: ``Mar 21 10:15:30.123 UTC``
    m = re.match(
        r"([A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:\s+[A-Z]{1,5})?)",
        s,
    )
    if m:
        return m.group(1)

    # Uptime: ``00:01:23`` or ``7:04``
    m = re.match(r"(\d{1,}:\d{2}(?::\d{2})?)", s)
    if m:
        return m.group(1)

    return None


def _parse_syslog_line(line: str):
    """Parse a Cisco syslog line into (timestamp, severity, message)."""
    # Phase 1: find the facility marker — this is consistent across all formats
    m = re.search(r"%(?P<fac>[A-Z0-9_]+-(?P<lvl>\d)-[A-Z0-9_]+):\s*(?P<msg>.*)", line)
    if not m:
        return None, None, line

    lvl = m.group("lvl")
    msg = m.group("msg").strip()

    # Phase 2: everything before the '%' is the prefix (timestamp + optional noise)
    prefix = line[: m.start()]
    ts = _extract_timestamp(prefix)

    level_map = {
        "0": "EMERGENCY", "1": "ALERT", "2": "CRITICAL", "3": "ERROR",
        "4": "WARNING", "5": "NOTICE", "6": "INFO", "7": "DEBUG",
    }
    severity = level_map.get(str(lvl), None)
    return ts, severity, msg or line

def capture_device_output(device_details: dict):
    hostname = device_details["hostname"]
    device_type = device_details["device_type"]

    netmiko_params = {
        "device_type": device_details["device_type"],
        "host": device_details["host"],
        "username": device_details["username"],
        "password": device_details["password"],
        "secret": device_details["secret"],
        "fast_cli": device_details.get("fast_cli", False),
        "timeout": 30,
        "session_timeout": 60,
    }

    conn = get_connection(netmiko_params)
    if conn:
        show_ver = show_version(conn, device_type)
        resources = show_resources(conn, device_type)
        interfaces = show_interface(conn)
        mac_address = show_mac_address_table(conn)
        ip_routes = show_ip_route(conn, device_type)
        arp_table = show_arp(conn, device_type)
        loggs = show_logg(conn, device_type)

        env_chunks = []
        for cmd in [
            "show environment all",
            "show environment",
            "show env all",
            "show env",
            "show environment power",
            "show environment fan",
        ]:
            try:
                out = conn.send_command(cmd)
                if out and "Invalid input" not in out:
                    env_chunks.append(out)
            except Exception: continue
        env_text = "\n".join(env_chunks)

        try:
            raw_logging = conn.send_command("show logging last 200")
        except Exception: raw_logging = ""

        temperature = extract_temperature(env_text) if env_text else None
        fan_status = extract_fan_status(env_text) if env_text else None
        psu_status = extract_psu_status(env_text) if env_text else None

        parsed_logs = extract_logs(raw_logging) if raw_logging else []
        if not parsed_logs and loggs:
            parsed_logs = extract_logs("\n".join(loggs))

        data = {
            "ip": device_details.get("host", ""),
            "health_check": {
                "hostname": show_ver.get("hostname", hostname),
                "uptime": show_ver.get("uptime", ""),
                "version": show_ver.get("version", ""),
                "cpu_utilization": resources.get("cpu_utilization", ""),
                "memory_utilization": resources.get("memory_utilization", ""),
                "storage_utilization": resources.get("storage_utilization", ""),
                "temperature": temperature,
                "fan_status": fan_status,
                "psu_status": psu_status,
            },
            "interfaces": interfaces,
            "mac_address_table": mac_address,
            "routing_table": ip_routes,
            "arp_table": arp_table,
            "logs": loggs,
            "parsed_logs": parsed_logs,
        }
        conn.disconnect()
        return data
    else:
        return None

def autosize_columns(ws: Worksheet) -> None:
    for col in ws.columns:
        first_cell = col[0]
        if first_cell.column is None: continue
        col_letter = get_column_letter(first_cell.column)
        max_len = 0
        for cell in col:
            try:
                val = "" if cell.value is None else str(cell.value)
                if len(val) > max_len: max_len = len(val)
            except Exception: pass
        ws.column_dimensions[col_letter].width = max_len + 2

def _status_to_text(val):
    if isinstance(val, list): return ", ".join(str(v) for v in val if v is not None)
    if val is None: return ""
    return str(val)

def generate_health_report(data: dict, output_path: str):
    wb = Workbook()

    # ---------------------------
    # Sheet 1: Health Check
    # ---------------------------
    ws_health = wb.active
    ws_health.title = "Health Check"

    headers_health = ["Hostname", "IP", "Version", "Cpu utilization", "Memory utilization", "Storage utilization", "Uptime", "PSU", "FAN", "Temperature (C)", "CRC"]
    ws_health.append(headers_health)

    for hostname, device_data in data.items():
        if not device_data: continue
        health = device_data.get("health_check", {}) or {}
        interfaces = device_data.get("interfaces", []) or []

        # --- Hitung CRC summary langsung di sini ---
        crc_status = ""
        if interfaces:
            has_crc_error = False
            for intf in interfaces:
                crc_raw = intf.get("crc")
                if crc_raw in (None, ""):
                    continue

                try:
                    crc_int = int(str(crc_raw).strip())
                except ValueError:
                    continue

                if crc_int > 0:
                    has_crc_error = True
                    break

            crc_status = "NOK" if has_crc_error else "OK"

        # --- Temperature cell formatting ---
        temp_val = health.get("temperature", "")
        if isinstance(temp_val, list):
            temp_cell = ", ".join(str(v) for v in temp_val if v is not None)
        else:
            temp_cell = temp_val if temp_val is not None else ""

        row = [
            health.get("hostname", hostname),
            device_data.get("ip", ""),
            health.get("version", ""),
            health.get("cpu_utilization", ""),
            health.get("memory_utilization", ""),
            health.get("storage_utilization", ""),
            health.get("uptime", ""),
            _status_to_text(health.get("psu_status")),
            _status_to_text(health.get("fan_status")),
            temp_cell,
            crc_status,
        ]
        ws_health.append(row)
    autosize_columns(ws_health)

    # ---------------------------
    # Sheet 2: CRC Interfaces
    # ---------------------------
    ws_crc = wb.create_sheet("CRC Interfaces")
    ws_crc.append(["Hostname", "Interface", "CRC", "Link status", "Protocol status", "Description"])

    current_row = 2
    for hostname, device_data in data.items():
        if not device_data: continue
        interfaces = device_data.get("interfaces", []) or []

        first_row_for_host = None
        rows_for_this_host = 0

        for intf in interfaces:
            crc_raw = intf.get("crc", "")
            crc = "" if crc_raw is None else str(crc_raw).strip()

            if crc in ("", "0"):
                continue

            ws_crc.append([
                hostname,
                intf.get("interface", ""),
                crc,
                intf.get("link_status", ""),
                intf.get("protocol_status", ""),
                intf.get("description", "")
            ])

            if first_row_for_host is None:
                first_row_for_host = current_row

            current_row += 1
            rows_for_this_host += 1

        if first_row_for_host is not None and rows_for_this_host > 1:
            ws_crc.merge_cells(
                start_row=first_row_for_host,
                start_column=1,
                end_row=first_row_for_host + rows_for_this_host - 1,
                end_column=1,
            )
            master_cell = ws_crc.cell(first_row_for_host, 1)
            master_cell.value = hostname
            master_cell.alignment = Alignment(vertical="center")

    autosize_columns(ws_crc)

    # ---------------------------
    # Sheet 3: Logs
    # ---------------------------
    ws_logs = wb.create_sheet("Logs")
    ws_logs.append(["Hostname", "Timestamp", "Severity", "Message"])
    for hostname, device_data in data.items():
        if not device_data: continue
        logs = device_data.get("parsed_logs") or device_data.get("logs") or []
        if not isinstance(logs, list): continue

        for raw_line in logs[-500:]:
            if raw_line is None: continue
            if not isinstance(raw_line, str): raw_line = str(raw_line)
            ts, severity, msg = _parse_syslog_line(raw_line)
            ws_logs.append([hostname, ts, severity, msg or raw_line])
    autosize_columns(ws_logs)

    # Bersihkan sheet default "Sheet" kalau masih ada dan kosong
    if "Sheet" in wb.sheetnames:
        std = wb["Sheet"]
        if std.max_row == 1 and std["A1"].value is None:
            wb.remove(std)

    wb.save(output_path)
    return output_path


def _parse_pct(value: str) -> float | None:
    """Parse a percentage string like '75%' or '80.25%' to a float, or None if unparseable."""
    try:
        return float(str(value).strip().rstrip("%"))
    except (ValueError, AttributeError):
        return None

CPU_THRESHOLD = 80.0
MEMORY_THRESHOLD = 80.0
STORAGE_THRESHOLD = 80.0

def summarize_legacy_health(data: dict):
    """Build a short digest from legacy health snapshot data."""
    summary = {
        "total_devices": 0,
        "devices_with_crc": 0,
        "devices_with_logs": 0,
        "devices_with_high_cpu": 0,
        "devices_with_high_memory": 0,
        "devices_with_high_storage": 0,
        "attention_hosts": [],
    }

    for hostname, device_data in data.items():
        if not device_data:
            continue

        summary["total_devices"] += 1
        interfaces = device_data.get("interfaces", []) or []
        logs = device_data.get("parsed_logs") or device_data.get("logs") or []
        health = device_data.get("health_check", {}) or {}

        has_crc = False
        for intf in interfaces:
            crc_raw = intf.get("crc")
            if crc_raw in (None, ""):
                continue
            try:
                if int(str(crc_raw).strip()) > 0:
                    has_crc = True
                    break
            except ValueError:
                continue

        has_logs = bool(logs)

        cpu = _parse_pct(health.get("cpu_utilization", ""))
        mem = _parse_pct(health.get("memory_utilization", ""))
        storage = _parse_pct(health.get("storage_utilization", ""))

        has_high_cpu = cpu is not None and cpu > CPU_THRESHOLD
        has_high_mem = mem is not None and mem > MEMORY_THRESHOLD
        has_high_storage = storage is not None and storage > STORAGE_THRESHOLD

        if has_crc:
            summary["devices_with_crc"] += 1
        if has_logs:
            summary["devices_with_logs"] += 1
        if has_high_cpu:
            summary["devices_with_high_cpu"] += 1
        if has_high_mem:
            summary["devices_with_high_memory"] += 1
        if has_high_storage:
            summary["devices_with_high_storage"] += 1
        if has_crc or has_high_cpu or has_high_mem or has_high_storage:
            summary["attention_hosts"].append(hostname)

    summary["attention_hosts"] = sorted(summary["attention_hosts"])
    return summary

def take_legacy_snapshot(
    devices: dict,
    snapshot_dir: str,
    health_report_path: str,
    compress: bool = False,
    progress=None,
    task=None,
    workers=10,
):
    os.makedirs(snapshot_dir, exist_ok=True)
    timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    snapshot_path = os.path.join(snapshot_dir, f"legacy_snapshot_{timestamp}.json")

    results = {}
    def process_dev(item):
        name, details = item
        try:
            res = capture_device_output(details)
        except Exception as e:
            console.print(f"[yellow]Warning: {name} failed unexpectedly: {e}[/yellow]")
            res = None
        return name, res

    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = [executor.submit(process_dev, item) for item in devices.items()]
        for future in as_completed(futures):
            name, data = future.result()
            results[name] = data
            if progress and task:
                if isinstance(task, dict):
                    if name in task:
                        progress.advance(task[name])
                else:
                    progress.advance(task)

    written_snapshot_path = write_json_file(
        results, snapshot_path, compress=compress
    )

    generate_health_report(results, health_report_path)
    return {
        "snapshot_path": str(written_snapshot_path),
        "report_path": health_report_path,
        "summary": summarize_legacy_health(results),
    }
