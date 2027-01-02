"""Independent Netroku Backups worker. No access to Automation state or archives."""

import base64
import hashlib
import json
import os
import re
import shutil
import sqlite3
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import requests
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from netroku_cli.backup import (
    _collect_backup_command_output,
    _download_latest_apic_snapshot,
)

PART = 1024 * 1024


def timestamp():
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def encode(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def cli(device, plan, connect):
    with connect(
        device_type="cisco_nxos" if device["platform"] == "nxos" else "cisco_ios",
        ip=device["ip"],
        secret=device["credentials"]["password"],
        fast_cli=False,
        **device["credentials"],
    ) as conn:
        conn.enable()
        results = []
        serial = None
        for command in plan["commands"]:
            for _ in range(plan["retries"] + 1):
                text = _collect_backup_command_output(conn, command, plan["timeout"])
                if text.startswith("[NETROKU COMMAND ERROR]"):
                    status = (
                        "timeout"
                        if re.search(
                            "timeout|timed out|pattern not detected",
                            text,
                            re.IGNORECASE,
                        )
                        else "failed"
                    )
                    text = "[NETROKU COMMAND ERROR]"
                elif text.startswith("[NETROKU WARNING]"):
                    # Exception messages can carry sensitive connection details.
                    text = "\n".join(text.splitlines()[2:])
                    status = "failed"
                elif re.search(
                    r"(?im)^\s*%\s*(invalid|incomplete|ambiguous|unrecognized)", text
                ):
                    status = "unsupported"
                    break
                elif not text.strip() or re.search(
                    r"(?im)permission denied|authorization failed|--\s*More\s*--|^\s*%\s*Error",
                    text,
                ):
                    status = "failed"
                else:
                    status = "success"
                    if command == "show version":
                        match = re.search(
                            r"(?im)^\s*(?:Processor board ID|System serial number\s*:)\s*(\S+)",
                            text,
                        )
                        if match:
                            serial = match[1]
                    break
            results.append({"status": status, "output": text})
        sections = ["host: " + device["ip"]]
        for command, result in zip(plan["commands"], results):
            sections.append("### Command: " + command + "\n" + result["output"])
        return results, ("\n\n".join(sections) + "\n").encode(), serial


def collect(device, plan, connect=None):
    at = timestamp()
    try:
        if device["platform"] == "apic":
            with tempfile.TemporaryDirectory() as folder:
                info = _download_latest_apic_snapshot(
                    {
                        "device": device["name"],
                        "site": "snapshot",
                        "ip": device["ip"],
                        **device["credentials"],
                    },
                    Path(folder),
                )
                if info["status"] != "success":
                    raise RuntimeError("snapshot unavailable")
                raw = Path(info["backup_path"]).read_bytes()
            results = [{"status": "success", "output": base64.b64encode(raw).decode()}]
            serial = None
        else:
            if connect is None:
                from netmiko import ConnectHandler

                connect = ConnectHandler
            results, raw, serial = cli(device, plan, connect)
        return encode(
            {
                "collected": at,
                "results": results,
                "digest": digest(raw),
                "serial": serial,
                "unreachable": False,
            }
        )
    except Exception:  # noqa: BLE001 - isolate device failures without logging SSH details
        return encode(
            {
                "collected": at,
                "results": [],
                "digest": None,
                "serial": None,
                "unreachable": True,
            }
        )


def due(plan, now):
    if plan["manual"]:
        yield plan["manual"]
    local = now.astimezone(ZoneInfo(plan["zone"]))
    minute = local.hour * 60 + local.minute
    if plan["enabled"] and (minute - plan["minute"]) % (plan["hours"] * 60) == 0:
        yield digest((plan["id"] + local.strftime(":%Y%m%d%H%M")).encode())


class Queue:
    def __init__(self, folder, key):
        folder.mkdir(parents=True, exist_ok=True)
        self.folder = folder
        self.cipher = AESGCM(key)
        self.db = sqlite3.connect(folder / "queue.sqlite")
        self.db.executescript("""
            PRAGMA auto_vacuum=FULL;
            CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, created TEXT, payload BLOB, state TEXT);
            CREATE TABLE IF NOT EXISTS outputs(job TEXT,device TEXT,data BLOB, PRIMARY KEY(job,device));
            CREATE TABLE IF NOT EXISTS cache(id TEXT PRIMARY KEY, data BLOB);
        """)

    def seal(self, name, raw):
        nonce = os.urandom(12)
        return nonce + self.cipher.encrypt(nonce, raw, name.encode())

    def open(self, name, data):
        return self.cipher.decrypt(data[:12], data[12:], name.encode())

    def update_schedules(self, schedules):
        # Inventory approvals and maintenance are checked on every successful poll.
        # Independent schedules keep their original offline behavior.
        self.cache([s for s in schedules if not s["id"].startswith("inventory-")])
        return schedules

    def cache(self, plan=None):
        if plan is not None:
            raw = encode(plan)
            previous = self.db.execute(
                "SELECT data FROM cache WHERE id='plan'"
            ).fetchone()
            if previous and self.open("plan", previous[0]) == raw:
                return plan
            with self.db:
                self.db.execute(
                    "INSERT OR REPLACE INTO cache VALUES ('plan',?)",
                    (self.seal("plan", raw),),
                )
        row = self.db.execute("SELECT data FROM cache WHERE id='plan'").fetchone()
        return json.loads(self.open("plan", row[0])) if row else []

    def health(self):
        count, oldest, blocked = self.db.execute(
            "SELECT count(*),min(created),sum(state='blocked') FROM jobs WHERE state!='done'"
        ).fetchone()
        return {
            "pending": count,
            "oldest": oldest,
            "blocked": blocked or 0,
            "free": shutil.disk_usage(self.folder).free,
        }

    def enqueue(self, plans, now, last_poll=None):
        with self.db:
            for plan in plans:
                if not plan["devices"]:
                    continue
                # Long-running collections can span a scheduled minute. Catch the
                # most recent occurrence once, without replaying a backlog.
                jobs = list(due(plan, now))
                if (
                    last_poll
                    and plan["enabled"]
                    and not any(job != plan["manual"] for job in jobs)
                ):
                    previous = now.replace(second=0, microsecond=0) - timedelta(
                        minutes=1
                    )
                    while previous > last_poll and now - previous <= timedelta(days=1):
                        missed = list(due(dict(plan, manual=None), previous))
                        if missed:
                            jobs.extend(missed)
                            break
                        previous -= timedelta(minutes=1)
                for job in jobs:
                    if self.db.execute(
                        "SELECT 1 FROM jobs WHERE id=?", (job,)
                    ).fetchone():
                        continue
                    self.db.execute(
                        "INSERT INTO jobs VALUES (?,?,?,'collect')",
                        (job, timestamp(), self.seal(job, encode(plan))),
                    )

    def capture(self, collector=collect):
        for job, payload in self.db.execute(
            "SELECT id,payload FROM jobs WHERE state='collect' ORDER BY created"
        ).fetchall():
            plan = json.loads(self.open(job, payload))
            pending = [
                d
                for d in plan["devices"]
                if not self.db.execute(
                    "SELECT 1 FROM outputs WHERE job=? AND device=?", (job, d["id"])
                ).fetchone()
            ]
            n = plan["concurrency"]
            with ThreadPoolExecutor(n) as pool:
                for start in range(0, len(pending), n):
                    if (
                        self.health()["free"]
                        < int(os.getenv("BACKUP_MIN_FREE_MB", "512")) * PART
                    ):
                        print("Backups paused. Queue disk space low.", flush=True)
                        return
                    group = pending[start : start + n]
                    for d, raw in zip(
                        group,
                        pool.map(
                            lambda device, current=plan: collector(device, current),
                            group,
                        ),
                    ):
                        with self.db:
                            self.db.execute(
                                "INSERT INTO outputs VALUES (?,?,?)",
                                (job, d["id"], self.seal(job + d["id"], raw)),
                            )
            with self.db:
                self.db.execute("UPDATE jobs SET state='ready' WHERE id=?", (job,))

    def deliver(self, send):
        for job, at, payload in self.db.execute(
            """SELECT id,created,payload FROM jobs WHERE state='ready'
               OR (state='collect' AND EXISTS
                 (SELECT 1 FROM outputs WHERE job=jobs.id AND data IS NOT NULL))
               ORDER BY created"""
        ).fetchall():
            plan = json.loads(self.open(job, payload))
            path = "/runs/" + job
            try:
                targets = [
                    {k: v for k, v in d.items() if k != "credentials"}
                    for d in plan["devices"]
                ]
                send(
                    "PUT",
                    path,
                    encode(
                        {
                            "schema": 1,
                            "schedule": plan["id"],
                            "profile": plan["profile"],
                            "started": at,
                            "devices": targets,
                        }
                    ),
                )
                for device, data in self.db.execute(
                    "SELECT device,data FROM outputs WHERE job=? AND data IS NOT NULL",
                    (job,),
                ):
                    raw = self.open(job + device, data)
                    target = path + "/devices/" + device
                    for i in range(0, len(raw), PART):
                        send(
                            "PUT",
                            target + "/batches/" + str(i // PART),
                            raw[i : i + PART],
                        )
                    send(
                        "POST",
                        target + "/complete",
                        encode(
                            {
                                "schema": 1,
                                "parts": (len(raw) + PART - 1) // PART,
                                "digest": digest(raw),
                            }
                        ),
                    )
                    # Keep the row as a durable acknowledgment. This lets a
                    # partially filled queue drain even under disk pressure.
                    with self.db:
                        self.db.execute(
                            "UPDATE outputs SET data=NULL WHERE job=? AND device=?",
                            (job, device),
                        )
                if self.db.execute(
                    "SELECT count(*) FROM outputs WHERE job=?", (job,)
                ).fetchone()[0] < len(targets):
                    continue
                send("POST", path + "/complete", b"{}")
            except requests.HTTPError as error:
                if error.response.status_code not in (400, 404, 409, 413, 422):
                    raise
                print("Upload quarantined", job, error.response.status_code, flush=True)
                with self.db:
                    self.db.execute(
                        "UPDATE jobs SET state='blocked' WHERE id=?", (job,)
                    )
                continue
            with self.db:
                self.db.execute("DELETE FROM outputs WHERE job=?", (job,))
                self.db.execute(
                    "UPDATE jobs SET state='done',payload=NULL WHERE id=?", (job,)
                )


def send(method, path, body=None):
    url = os.environ["BACKUP_APP_URL"].rstrip("/") + "/api/internal/backups" + path
    response = requests.request(
        method,
        url,
        headers={"Authorization": "Bearer " + os.environ["BACKUP_WORKER_TOKEN"]},
        data=body,
        timeout=(10, 120),
        allow_redirects=False,
    )
    response.raise_for_status()
    if response.status_code not in (200, 201):
        raise requests.RequestException("Unexpected response")
    data = response.json()
    if method != "GET" and data.get("ok") is not True:
        raise requests.RequestException("No acknowledgment")
    return data


def main():
    if (
        len(os.environ["BACKUP_WORKER_TOKEN"]) < 32
        or len(os.environ["BACKUP_QUEUE_KEY"]) != 64
    ):
        raise RuntimeError(
            "Configure BACKUP_WORKER_TOKEN and a 32-byte hex BACKUP_QUEUE_KEY"
        )
    queue = Queue(
        Path(os.getenv("BACKUP_DATA", "/queue")),
        bytes.fromhex(os.environ["BACKUP_QUEUE_KEY"]),
    )
    delay = 5
    last_poll = None
    while True:
        schedules = None
        try:
            plans = send("GET", "/plan")
            if plans["schema"] != 1:
                raise ValueError("Unsupported plan version")
            schedules = queue.update_schedules(plans["schedules"])
        except requests.HTTPError as error:
            if error.response.status_code in (401, 403):
                raise
        except requests.RequestException:
            pass
        now = datetime.now(UTC)
        queue.enqueue(schedules if schedules is not None else queue.cache(), now, last_poll)
        last_poll = now
        try:
            queue.deliver(send)
            send("POST", "/heartbeat", encode(queue.health()))
            delay = 5
        except requests.RequestException:
            delay = min(delay * 2, 30)
            print("Backups service unavailable. Keeping queued work.", flush=True)
        queue.capture()
        time.sleep(delay)


if __name__ == "__main__":
    main()
