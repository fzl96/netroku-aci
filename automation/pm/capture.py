"""Device evidence adapted from make_pm/script_pm.py and core/aci_event_collector.py."""

import re
from pathlib import Path
import requests
from PIL import Image, ImageDraw, ImageFont
from netroku_cli.lib.endpoint.legacy import connect_to_device
from netroku_cli.lib.aci.aci_client import login


def prepend_clock(conn, hostname, cmd_str, body_text):
    """Menambahkan hasil 'show clock' di atas setiap command yang dijalankan."""
    try:
        clock_out = conn.send_command("show clock").strip()
    except Exception:
        clock_out = "N/A"
    return f"{hostname}#show clock\n{clock_out}\n\n{hostname}#{cmd_str}\n{body_text}"


def extract_actual_values(device_type, sys_res_text, dir_text):
    """
    Melakukan parsing NILAI aktual dari variabel teks snapshot.
    Menjamin data tabel = data gambar karena berasal dari string yang sama.
    """
    stats = {"cpu": "N/A", "mem": "N/A", "storage": "N/A"}

    try:
        if device_type in ["cisco_nxos", "cisco_apic"]:
            # 1. Parsing CPU (100 - idle global)
            cpu_pattern = r"^\s*CPU states\s*:\s*[^%]+%\s*user,\s*[^%]+%\s*kernel,\s*([\d.]+)%\s*idle"
            cpu_match = re.search(cpu_pattern, sys_res_text, re.MULTILINE)
            if cpu_match:
                idle_val = float(cpu_match.group(1))
                stats["cpu"] = f"{100.0 - idle_val:.2f}%"

            # 2. Parsing Memory (Used / Total)
            mem_match = re.search(
                r"Memory usage:\s+(\d+)K\s+total,\s+(\d+)K\s+used", sys_res_text
            )
            if mem_match:
                total_k = int(mem_match.group(1))
                used_k = int(mem_match.group(2))
                stats["mem"] = f"{(used_k / total_k) * 100:.2f}%"

            # 3. Parsing Storage
            if device_type == "cisco_apic":
                # Parsing df -H khusus /bootflash untuk APIC
                storage_pattern = r"(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+/bootflash"
                storage_match = re.search(storage_pattern, dir_text)
                if storage_match:
                    stats["storage"] = f"{storage_match.group(5)} Used"
            else:
                # Storage NX-OS asli
                st_match = re.search(r"(\d+)\s+bytes\s+used", dir_text)
                if st_match:
                    stats["storage"] = f"{int(int(st_match.group(1)) / 1000000000)} GB"

            # 4. Parsing Version (Spesifik per tipe)
            if device_type == "cisco_nxos":
                ver_match = re.search(
                    r"NXOS:\s+version\s+([\d\.\(\)a-zA-Z]+)", sys_res_text
                )
            else:  # cisco_apic
                ver_match = re.search(
                    r"kickstart:\s+version\s+([\d\.\(\)a-zA-Z]+)", sys_res_text
                )

            stats["version"] = ver_match.group(1) if ver_match else "N/A"

            # 5. Parsing Uptime (Sama untuk keduanya)
            uptime_match = re.search(r"Kernel uptime is\s+(.+)", sys_res_text)
            if uptime_match:
                stats["uptime"] = uptime_match.group(1).strip()
            else:
                stats["uptime"] = "N/A"

        elif device_type == "cisco_xe":
            # --- LOGIKA CISCO XE ---
            cpu_match = re.search(
                r"CPU utilization for five seconds:\s+(\d+)%", sys_res_text
            )
            if cpu_match:
                stats["cpu"] = f"{cpu_match.group(1)}%"

            mem_match = re.search(
                r"System memory:\s+(\d+)K\s+total,\s+(\d+)K\s+used", sys_res_text
            )
            if mem_match:
                total_k = int(mem_match.group(1))
                used_k = int(mem_match.group(2))
                stats["mem"] = f"{(used_k / total_k) * 100:.2f}%"

            st_match = re.search(
                r"(\d+)\s+bytes\s+total\s+\((\d+)\s+bytes\s+free\)", dir_text
            )
            if st_match:
                total_bytes = int(st_match.group(1))
                free_bytes = int(st_match.group(2))
                used_bytes = total_bytes - free_bytes
                stats["storage"] = f"{int(used_bytes / 1000000000):.2f} GB"

            ver_match = re.search(
                r"Cisco IOS XE Software, Version\s+([\d\.\(\)a-zA-Z]+)", sys_res_text
            )
            if ver_match:
                stats["version"] = ver_match.group(1)
            else:
                stats["version"] = "N/A"

            uptime_match = re.search(r"uptime is\s+(.+)", sys_res_text)
            if uptime_match:
                stats["uptime"] = uptime_match.group(1).strip()
            else:
                stats["uptime"] = "N/A"

    except (ValueError, ZeroDivisionError):
        pass

    return stats


def event_history(device):
    host = device["apic"]
    cookies, _ = login(host, device["username"], device["password"])
    try:
        leaf = device["leaf"]
        response = requests.get(
            f"https://{host}/api/node/class/eventRecord.json",
            cookies=cookies,
            timeout=60,
            verify=False,
            allow_redirects=False,
            params={
                "query-target-filter": f'wcard(eventRecord.affected, "topology/pod-1/node-{leaf}/sys")',
                "order-by": "eventRecord.created|desc",
                "page-size": "75",
            },
        )
        response.raise_for_status()
        records = [
            entry["eventRecord"]["attributes"] for entry in response.json()["imdata"]
        ]
        return (
            "\n".join(
                f"{r.get('created')} - {r.get('severity')} - [{r.get('code')}] {r.get('descr')}"
                for r in records
            )
            or "No event records"
        )
    finally:
        try:
            requests.get(
                f"https://{host}/api/aaaLogout.json",
                cookies=cookies,
                verify=False,
                timeout=10,
                allow_redirects=False,
            )
        except requests.RequestException:
            pass


def commands(platform):
    xe = platform == "cisco_xe"
    leaf = platform == "cisco_apic"
    checks = {
        "show_version": "show version",
        "environment_fan": "show environment fan",
        "environment_power": (
            "show environment power all" if xe else "show environment power"
        ),
        "ip_bgp": (
            "show ip bgp summary vrf all"
            if platform == "cisco_nxos"
            else "show bgp all summary vrf all"
        ),
        "ip_ospf_neigh_vrf": (
            "show ip ospf neigh" if xe else "show ip ospf neigh vrf all"
        ),
    }
    if xe:
        checks["ip_ospf_neigh"] = checks.pop("ip_ospf_neigh_vrf")
        checks.update(
            proc_cpu="show proc cpu plat | in CPU",
            proc_mem="show proc mem plat | in System mem",
            disk_usage="dir | in free",
            ip_int_br="show ip int br | ex una",
            show_logg="show logg last 40",
        )
    else:
        checks.update(
            system_resources="show system resources",
            disk_usage="df -H" if leaf else "dir",
        )
        if leaf:
            checks.update(
                isis_adjacency="show isis adjacency vrf all",
                ip_int_br_vrf="show ip interface brief vrf all | grep -v unassigned | grep -v unnumbered | grep -v '(lo0)'",
            )
        else:
            checks.update(
                ip_int_br_vrf="show ip int br vrf all", show_logg="show logg last 50"
            )
    return checks


def evidence_image(text, path):
    font = ImageFont.truetype(str(Path(__file__).with_name("CascadiaMono.ttf")), 24)
    lines = text.expandtabs(4).splitlines()
    if len(lines) > 160:
        lines = lines[:160] + ["[Long output truncated]"]
    lines = [s if len(s) <= 180 else s[:177] + "..." for s in lines]
    width = int(max(font.getlength(s) for s in lines)) + 48
    image = Image.new("RGB", (width, len(lines) * 34 + 48), "white")
    ImageDraw.Draw(image).multiline_text(
        (24, 24), "\n".join(lines), font=font, fill="black", spacing=8
    )
    image.save(path)


def device_checks(device):
    checks = commands(device["device_type"])
    if device["gateway"]:
        checks["ping_gw"] = device["gateway"]
    if (
        device.get("apic")
        and device.get("leaf")
        and device["device_type"] == "cisco_apic"
    ):
        checks["show_logg"] = "ACI event records for leaf " + device["leaf"]
    return checks


def retry_checks(device, login, source):
    checks = set(device_checks(login))
    stats = device.get("stats") or {}
    if stats.get("combined_environment"):
        checks.discard("environment_fan")

    def absent(name):
        return not device["manual"].get(name) and not (
            source and (source / device["id"] / (name + ".png")).is_file()
        )

    retry = {name for name in checks if absent(name)}
    for field, name in {
        "cpu": "proc_cpu",
        "mem": "proc_mem",
        "storage": "disk_usage",
        "uptime": "show_version",
        "version": "show_version",
    }.items():
        if field in device["gaps"]:
            if field in ("cpu", "mem") and "system_resources" in checks:
                name = "system_resources"
            if name in checks:
                retry.add(name)
    return sorted(retry)


def capture(device, folder, only=None):
    conn = connect_to_device(device)
    if not conn:
        return {"state": "Connection failed"}
    missing = []
    raw = {}
    try:
        checks = device_checks(device)
        if only is not None:
            checks = {name: cmd for name, cmd in checks.items() if name in only}
        combined = False
        folder.mkdir()
        for label, command in checks.items():
            if device["device_type"] == "cisco_xe" and label.startswith("environment_"):
                model = r"(?<![a-z0-9])c?(?:8500|9500)(?:l|x)?(?![a-z0-9])"
                if device.get("combined_environment") or re.search(
                    model, device["hostname"] + " " + raw.get("show_version", ""), re.I
                ):
                    combined = True
                    if label == "environment_fan":
                        continue
                    command = "show platform"
            try:
                if command.startswith("ACI event"):
                    response = event_history(device)
                elif label == "ping_gw":
                    response = conn.send_command_timing(command)
                else:
                    response = conn.send_command(command)
                if not response.strip() or re.search(
                    r"% Invalid command|Invalid input detected|process currently not running",
                    response,
                    re.I,
                ):
                    missing.append(label)
                    continue
                raw[label] = response
                evidence_image(
                    prepend_clock(conn, device["hostname"], command, response),
                    folder / (label + ".png"),
                )
            except Exception:
                missing.append(label)
        stats = extract_actual_values(
            device["device_type"],
            "\n".join(
                raw.get(k, "")
                for k in ("system_resources", "proc_cpu", "proc_mem", "show_version")
            ),
            raw.get("disk_usage", ""),
        )
        stats["state"] = "Collected" if not missing else "Partial" if raw else "Failed"
        if combined:
            stats["combined_environment"] = True
        stats["missing"] = missing
        return stats
    finally:
        conn.disconnect()
