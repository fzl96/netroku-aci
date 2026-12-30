"""Netroku adapters. Inputs stay in memory, outputs are scoped to a single run."""

import json
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile
import requests
from openpyxl import Workbook
from rich.console import Console

import advisories
import audit
import branches
import cutover
import wlc
from netroku_cli import backup
from netroku_cli.lib.aci import compare as aci_compare, snapshot as aci_snapshot
from netroku_cli.lib.aci.health import ACIHealthChecker
from netroku_cli.lib.endpoint import legacy
from netroku_cli.lib.legacy import compare, snapshot
from netroku_cli.lib.utils import load_json_file, write_json_file
from settings import webex

HERE = Path(__file__).parent


class Progress:
    """Counts finished devices for the page while a job runs."""

    def __init__(self, path):
        self.path, self.done, self.total = path, 0, 0
        self.lock = threading.Lock()

    def add(self, done=0, total=0):
        with self.lock:
            self.done += done
            self.total += total
            text = json.dumps({"done": self.done, "total": self.total})
            try:
                temporary = self.path.with_suffix(".tmp")
                temporary.write_text(text, encoding="utf8")
                temporary.replace(self.path)
            except OSError:
                pass  # Progress is a courtesy and must not fail a job.


progress = None


def map_devices(devices, workers, collect):
    if progress:
        progress.add(total=len(devices))

    def attempt(device):
        try:
            return collect(device)
        except Exception:
            # Network exceptions can include request bodies or credentials.
            return None
        finally:
            if progress:
                progress.add(done=1)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(zip(devices, pool.map(attempt, devices)))


def record(result, group, device, ok):
    counts = result["groups"].setdefault(group, {"success": 0, "failed": 0})
    counts["success" if ok else "failed"] += 1
    if not ok:
        result["failures"].append(
            [
                group,
                device.get("site", ""),
                device.get("hostname") or device.get("device", ""),
                device["ip"],
            ]
        )


def collect_config(device, path, commands):
    conn = legacy.connect_to_device(device)
    if not conn:
        return False
    try:
        sections = [f"host: {device['ip']}\n"]
        valid = False
        for command in commands:
            text = backup._collect_backup_command_output(conn, command).strip()
            if command == "show run":
                valid = bool(text) and not any(
                    error in text.lower()
                    for error in (
                        "[netroku command error]",
                        "invalid input",
                        "authorization failed",
                        "access denied",
                        "permission denied",
                        "incomplete command",
                        "ambiguous command",
                    )
                )
            sections.append(f"### Command: {command}\n{text}\n")
        if valid:
            path.write_text("\n".join(sections), encoding="utf8")
        return valid
    finally:
        conn.disconnect()


def backups(config, out, result):
    result["nodes"] = {}
    for group, devices in config["devices"].items():
        nodes = result["nodes"][group] = []
        commands = (
            (HERE / ("branch_commands.txt" if group == "Branch" else "commands.txt"))
            .read_text()
            .splitlines()
        )

        def collect(device):
            folder = out / group / device["site"]
            folder.mkdir(parents=True, exist_ok=True)
            if group == "APIC":
                folder = folder / device.get("backup_name", device["device"])
                folder.mkdir()
                info = backup._download_latest_apic_snapshot(device, folder)
                return info["status"] == "success"
            return collect_config(
                device,
                folder / (device.get("backup_name", device["hostname"]) + ".txt"),
                commands,
            )

        for device, ok in map_devices(devices, config["workers"][group], collect):
            record(result, group, device, ok)
            name = device.get("hostname") or device["device"]
            nodes.append(
                dict(
                    site=device["site"],
                    name=name,
                    ip=device["ip"],
                    success=bool(ok),
                    file=device.get("backup_name", name),
                )
            )
    for name, groups in [("dc-ho", ["DC", "HO", "APIC"]), ("branch", ["Branch"])]:
        paths = [
            p
            for g in groups
            for p in (out / g).rglob("*")
            if p.is_file() and p.suffix != ".part"
        ]
        if paths:
            with ZipFile(
                out / f"backup-{name}.zip", "w", ZIP_DEFLATED, allowZip64=True
            ) as archive:
                for path in paths:
                    archive.write(path, path.relative_to(out))


def health(feature, config, out, result, previous):
    group, devices = next(iter(config["devices"].items()))
    workers = config["workers"][group]
    report = str(out / f"{feature}.xlsx")
    targets = {
        d["hostname"]: {**d, "host": d["ip"], "secret": d["password"]} for d in devices
    }
    if feature == "health-legacy":
        info = snapshot.take_legacy_snapshot(
            targets, str(out), report, compress=True, workers=workers
        )
        current = Path(info["snapshot_path"])
        data = load_json_file(current)
        successful = {k for k, v in data.items() if v}
        compare_fn, save_fn = compare.compare_snapshots, compare.save_compare_report
    else:

        def snapshot_site(d):
            try:
                return (
                    aci_snapshot.take_aci_snapshot(
                        d["ip"], d["username"], d["password"]
                    ),
                    None,
                )
            except Exception as exc:
                code = getattr(getattr(exc, "response", None), "status_code", None)
                return None, f"HTTP {code}" if code else type(exc).__name__

        responses = map_devices(devices, workers, snapshot_site)
        data = {}
        warnings = []
        for d, response in responses:
            value, reason = response or (None, None)
            if value:
                data[d["hostname"]] = value
            else:
                warnings.append(f"{d['hostname']}: {reason or 'No snapshot data'}")
        if warnings:
            result["snapshotWarnings"] = warnings
        current = write_json_file(data, out / "aci.json", compress=True)
        info = ACIHealthChecker(Console(quiet=True)).run_health_check(
            targets, report, workers=workers
        )
        successful = set(info["summary"]["sites"])
        info["summary"]["snapshots_saved"] = len(data)
        compare_fn, save_fn = (
            aci_compare.compare_aci_snapshots,
            aci_compare.save_aci_compare_report,
        )
    current = current.rename(out / "snapshot.json.gz")
    for device in devices:
        record(result, group, device, device["hostname"] in successful)
    summary = info["summary"]
    result["metrics"] = {
        k.replace("devices_with_", "").replace("_", " "): v
        for k, v in summary.items()
        if isinstance(v, int)
    }
    if "sites" in summary:
        for key in ("high_cpu_nodes", "high_memory_nodes"):
            result["metrics"][key.replace("_", " ")] = sum(
                s[key] for s in summary["sites"].values()
            )
    if (
        previous
        and len(successful) == len(devices)
        and not result.get("snapshotWarnings")
    ):
        changes = compare_fn(str(previous / "snapshot.json.gz"), str(current))
        save_fn(changes, str(out / "comparison.xlsx"))


def failed_report(result, out):
    wb = Workbook()
    wb.remove(wb.active)
    for group in result["groups"]:
        ws = wb.create_sheet(group.replace("/", "-"))
        ws.append(["Group", "Site", "Device", "IP / host"])
        for row in result["failures"]:
            if row[0] == group:
                ws.append(row)
    wb.save(out / "failed-hosts.xlsx")


def notify(feature, config, out, result):
    token, room = webex(feature, config)
    if not token or not room:
        return "Not forwarded"
    lines = [f"## Netroku · {feature.replace('-', ' ').title()}", out.name]
    for name, counts in result["groups"].items():
        lines.append(
            f"**{name}** · {counts['success']} successful, {counts['failed']} failed"
        )
    for label, count in result["metrics"].items():
        lines.append(f"{label.title()} · {count}")
    url = "https://webexapis.com/v1/messages"
    headers = {"Authorization": f"Bearer {token}"}
    try:
        requests.post(
            url,
            headers=headers,
            json={"roomId": room, "markdown": "\n\n".join(lines)},
            timeout=30,
        ).raise_for_status()
        for path in sorted(out.glob("*.xlsx")):
            with path.open("rb") as f:
                requests.post(
                    url,
                    headers=headers,
                    data={"roomId": room},
                    files={"files": (path.name, f)},
                    timeout=90,
                ).raise_for_status()
        return "Sent"
    except (requests.RequestException, OSError):
        return "Delivery failed"


def execute(feature, config, out, previous=None, request=None):
    global progress
    out.mkdir(parents=True, exist_ok=False)
    progress = Progress(out / "progress.json")
    result = {"groups": {}, "metrics": {}, "failures": []}
    if config.get("discover"):
        config = {**config, "devices": branches.with_switches(config, map_devices)}
    if feature == "backup":
        backups(config, out, result)
    elif feature in ("health-legacy", "health-aci"):
        health(feature, config, out, result, previous)
    elif feature == "branch-audit":
        audit.run(config, out, result, map_devices, record)
    elif feature == "branch-discovery":
        branches.run(config, out, result, map_devices, record)
    elif feature == "security-advisories":
        advisories.run(config, out, result, map_devices, record)
    elif feature == "wlc-checklist":
        wlc.run(config, out, result, map_devices, record)
    elif feature == "cutover":
        cutover.run(config, out, result, map_devices, record, request)
    else:
        raise ValueError("Unknown collection type")
    if result["failures"]:
        failed_report(result, out)
    result["webex"] = notify(feature, config, out, result)
    result.pop("failures")
    succeeded = sum(c["success"] for c in result["groups"].values())
    failed = sum(c["failed"] for c in result["groups"].values())
    result["status"] = (
        "failed"
        if not succeeded
        else (
            "partial"
            if failed or result.get("snapshotWarnings") or result.get("warnings")
            else "success"
        )
    )
    result["files"] = sorted(
        p.relative_to(out).as_posix()
        for p in out.rglob("*")
        if p.is_file()
        and (
            p.suffix in (".txt", ".xlsx", ".docx", ".zip") or p.name.endswith(".tar.gz")
        )
    )
    return result
