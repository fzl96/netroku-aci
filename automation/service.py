"""Private single-instance automation worker and durable run queue."""

import difflib
import hmac
import json
import os
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote
from zoneinfo import ZoneInfo

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from flask import Flask, request, send_file
from werkzeug.exceptions import HTTPException

import access
import cutover
import dnac
from settings import (
    DATA,
    FORMATS,
    HEALTH_GROUPS,
    health_feature,
    inventory,
    ZONE,
    Invalid,
    configure,
    next_due,
    output_base,
    public_settings,
    roots,
)

directory = dnac.Directory()
app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 32 * 1024 * 1024


def key(purpose):
    secret = bytes.fromhex(os.environ["ENCRYPTION_KEY"])
    if len(secret) != 32:
        raise RuntimeError("Set a 32-byte ENCRYPTION_KEY.")
    return hmac.digest(secret, ("netroku-automation:" + purpose).encode(), "sha256")


def encrypt(feature, config):
    nonce = os.urandom(12)
    return nonce + AESGCM(key("inventory")).encrypt(
        nonce, json.dumps(config).encode(), feature.encode()
    )


def decode(feature, blob):
    return json.loads(
        AESGCM(key("inventory")).decrypt(blob[:12], blob[12:], feature.encode())
    )


@contextmanager
def database(write=False):
    db = sqlite3.connect(DATA / "automation.sqlite", timeout=10)
    db.row_factory = sqlite3.Row
    try:
        with db:
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
    finally:
        db.close()


def initialize():
    key("inventory")
    ZoneInfo(ZONE)
    DATA.mkdir(parents=True, exist_ok=True, mode=0o700)
    with database(True) as db:
        db.executescript("""
          CREATE TABLE IF NOT EXISTS profiles(feature TEXT PRIMARY KEY, config BLOB NOT NULL, due REAL);
          CREATE TABLE IF NOT EXISTS runs(
            id TEXT PRIMARY KEY, feature TEXT NOT NULL, created REAL NOT NULL, actor TEXT NOT NULL,
            status TEXT NOT NULL, folder TEXT NOT NULL, result TEXT NOT NULL DEFAULT '{}', finished REAL);
          CREATE INDEX IF NOT EXISTS history ON runs(feature,created DESC);
          CREATE UNIQUE INDEX IF NOT EXISTS active ON runs(feature) WHERE status IN ('queued','running');
          CREATE TABLE IF NOT EXISTS branch_templates(
            id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE NOT NULL,
            revision INTEGER NOT NULL, updated REAL NOT NULL, count INTEGER NOT NULL, config BLOB NOT NULL);
          CREATE TABLE IF NOT EXISTS branch_files(
            id TEXT PRIMARY KEY, templateId TEXT NOT NULL, template TEXT NOT NULL, revision INTEGER NOT NULL,
            branch TEXT NOT NULL, ip TEXT NOT NULL, engineer TEXT NOT NULL, requester TEXT NOT NULL,
            account TEXT NOT NULL, created REAL NOT NULL, filename TEXT UNIQUE NOT NULL);
          CREATE INDEX IF NOT EXISTS branch_history ON branch_files(created DESC);
        """)
        db.execute(
            """UPDATE runs SET status='failed',finished=?,result=?
            WHERE status IN ('running','aborting')""",
            (time.time(), json.dumps({"error": "Worker restarted during collection."})),
        )

        # Retain the encrypted profiles and archived files, but retire their jobs.
        db.execute(
            "UPDATE profiles SET due=NULL WHERE feature IN ('interfaces','endpoints') AND due IS NOT NULL"
        )
        db.execute(
            """UPDATE runs SET status='failed',finished=?,result=?
            WHERE feature IN ('interfaces','endpoints') AND status='queued'""",
            (time.time(), json.dumps({"error": "Inventory automation retired."})),
        )


def active(db, feature):
    return db.execute(
        "SELECT id FROM runs WHERE feature=? AND status IN ('queued','running','aborting')",
        (feature,),
    ).fetchone()


def enqueue(db, feature, config, actor, now):
    identifier = uuid.uuid4().hex
    stamp = datetime.fromtimestamp(now, ZoneInfo(ZONE)).strftime("%Y-%m-%d_%H-%M-%S")
    folder = output_base(feature, config) / (stamp + "_" + identifier[:8])
    db.execute(
        """INSERT INTO runs(id,feature,created,actor,status,folder)
        VALUES (?,?,?,?,'queued',?)""",
        (identifier, feature, now, actor, str(folder)),
    )
    return identifier


def checked_folder(path):
    folder = Path(path).resolve()
    if folder != Path(path) or not any(folder.is_relative_to(root) for root in roots()):
        raise Invalid("This run's storage is no longer mounted.")
    return folder


def previous_run(db, feature):
    row = db.execute(
        "SELECT folder FROM runs WHERE feature=? AND status='success' ORDER BY created DESC LIMIT 1",
        (feature,),
    ).fetchone()
    if row:
        folder = checked_folder(row["folder"])
        if folder.is_dir():
            return folder


def finish(identifier, result):
    with database(True) as db:
        now = time.time()
        updated = db.execute(
            "UPDATE runs SET status=?,finished=?,result=? WHERE id=? AND status='running'",
            (result["status"], now, json.dumps(result), identifier),
        )
        if not updated.rowcount:
            return
        # The queue loop is waiting on this child. Skip a recurrence that fell
        # inside the run instead of immediately starting the same job again.
        profile = db.execute(
            "SELECT feature,config FROM profiles JOIN runs USING(feature) WHERE id=? AND due<=?",
            (identifier, now),
        ).fetchone()
        if profile:
            config = decode(profile["feature"], profile["config"])
            db.execute(
                "UPDATE profiles SET due=? WHERE feature=?",
                (next_due(config, now), profile["feature"]),
            )


def run_job(identifier):
    from collectors import execute

    with database() as db:
        row = db.execute(
            """SELECT feature,config,folder,result FROM runs JOIN profiles USING(feature)
            WHERE id=? AND status='running'""",
            (identifier,),
        ).fetchone()
        feature = row["feature"]
        config = decode(feature, row["config"])
        out = checked_folder(row["folder"])
        previous = previous_run(db, feature) if feature in HEALTH_GROUPS else None
        if feature.startswith("pm:"):
            from pm.projects import execute_job

            result = execute_job(config, out)
            finish(identifier, result)
            return
        change = json.loads(row["result"]).get("request")
        shared = get_config(db, access.FEATURE)
    if change and feature == "cutover":
        # Chosen branches can come from an older list than the one typed now.
        names = change.get("names", {})
        chosen = [{"ip": s, "name": names.get(s, "")} for s in change["sites"]]
        config = {**config, "targets": {"Devices": chosen}}
    if change and change["mode"] == "check":
        change = None
    if change and time.time() > change["expires"]:
        # An approved change must not start long after it was approved.
        finish(
            identifier,
            {"status": "failed", "error": "Not started in time. Nothing changed."},
        )
        return
    try:
        config = access.prepare(feature, config, shared)
    except access.AccessError as error:
        finish(identifier, {"status": "failed", "error": str(error)})
        return
    result = execute(feature, config, out, previous, change)
    if previous:
        result["baseline"] = previous.name
    finish(identifier, result)


def tick(now):
    with database(True) as db:
        for profile in db.execute(
            "SELECT * FROM profiles WHERE due<=?", (now,)
        ).fetchall():
            feature = profile["feature"]
            try:
                config = decode(feature, profile["config"])
            except Exception:
                print("Cannot decrypt schedule for", feature, flush=True)
                continue
            if not active(db, feature):
                try:
                    enqueue(db, feature, config, "Schedule", now)
                except Invalid as error:
                    # Record a missed backup without silently using the default disk.
                    db.execute(
                        """INSERT INTO runs(id,feature,created,actor,status,folder,finished,result)
                           VALUES (?,?,?,'Schedule','failed',?,?,?)""",
                        (
                            uuid.uuid4().hex,
                            feature,
                            now,
                            config["root"],
                            now,
                            json.dumps({"error": str(error)}),
                        ),
                    )
            db.execute(
                "UPDATE profiles SET due=? WHERE feature=?",
                (next_due(config, now), feature),
            )
        row = db.execute(
            "SELECT id FROM runs WHERE status='queued' ORDER BY created LIMIT 1"
        ).fetchone()
        if row:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (row["id"],))
            return row["id"]


def watch_abort(identifier):
    # Runs only inside the isolated job process, including on Windows where
    # terminating the virtualenv launcher may leave its Python child running.
    while True:
        time.sleep(0.5)
        try:
            with database() as db:
                row = db.execute(
                    "SELECT status FROM runs WHERE id=?", (identifier,)
                ).fetchone()
            if row and row["status"] == "aborting":
                os._exit(2)
            if not row or row["status"] != "running":
                return
        except sqlite3.OperationalError:
            continue


def worker():
    while True:
        try:
            identifier = tick(time.time())
            if identifier:
                message = (
                    "Collection failed. Check storage, device access and inventory."
                )
                try:
                    subprocess.run(
                        [sys.executable, str(Path(__file__).resolve()), identifier],
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=21600,
                        check=True,
                    )
                except subprocess.TimeoutExpired:
                    message = "Collection exceeded six hours."
                except (OSError, subprocess.CalledProcessError):
                    pass
                with database(True) as db:
                    db.execute(
                        "UPDATE runs SET status='aborted',finished=? WHERE id=? AND status='aborting'",
                        (time.time(), identifier),
                    )
                # Only affects jobs that did not reach their own finish().
                finish(identifier, {"status": "failed", "error": message})
                continue
        except Exception as exc:
            print("Automation queue error", type(exc).__name__, flush=True)
        time.sleep(3)


@app.errorhandler(Exception)
def report_error(error):
    if isinstance(error, (Invalid, access.AccessError)):
        return {"error": str(error)}, 400
    if isinstance(error, HTTPException):
        return {"error": error.name}, error.code
    print("Automation request error", type(error).__name__, flush=True)
    return {"error": "Worker error. Check encryption key and storage."}, 500


def artifact(db, feature, identifier, index):
    row = db.execute(
        "SELECT result,folder FROM runs WHERE feature=? AND id=?", (feature, identifier)
    ).fetchone()
    if not row or index is None or index < 0:
        raise Invalid("Unknown file.")
    files = json.loads(row["result"]).get("files", [])
    if index >= len(files):
        raise Invalid("Unknown file.")
    folder = checked_folder(row["folder"])
    path = folder / files[index]
    if not path.is_file() or path.resolve() != path or not path.is_relative_to(folder):
        raise Invalid("File unavailable. Check the mounted volume.")
    return path


def file_response(db, feature):
    args = request.args
    path = artifact(db, feature, args.get("id"), args.get("file", type=int))
    if "against" not in args:
        return send_file(path, as_attachment=True, conditional=False)
    before = artifact(db, feature, args.get("against"), args.get("other", type=int))
    if feature != "backup" or any(
        p.suffix != ".txt" or p.stat().st_size > 8 * 1024 * 1024 for p in (before, path)
    ):
        raise Invalid("Compare two text backups of up to 8 MiB each.")

    def lines(p):
        return p.read_text(encoding="utf8", errors="replace").splitlines()

    return {
        "diff": "\n".join(
            difflib.unified_diff(
                lines(before), lines(path), before.name, path.name, lineterm=""
            )
        )
    }


def get_config(db, feature):
    row = db.execute(
        "SELECT config FROM profiles WHERE feature=?", (feature,)
    ).fetchone()
    return decode(feature, row["config"]) if row else {}


def save_profiles(db, feature, body, config, now):
    """Split one health CSV inside the same transaction as both profile writes."""
    uploads = body.get("uploads")
    first_setup = body.get("action") == "setup-health"
    if first_setup:
        if any(get_config(db, key) for key in HEALTH_GROUPS):
            return {
                "error": "Health Check is already configured. Refresh before editing."
            }, 409
        if (
            not isinstance(uploads, dict)
            or not uploads
            or not isinstance(body.get("workers"), dict)
        ):
            raise Invalid("Choose a health check CSV and worker count.")
    if feature in HEALTH_GROUPS and isinstance(uploads, dict) and uploads:
        group = HEALTH_GROUPS[feature]
        rows = inventory("health", "Health Check", uploads.get(group))
        groups = {key: [] for key in HEALTH_GROUPS}
        for row in rows:
            groups[health_feature(row)].append(row)
        if first_setup:
            for key, devices in groups.items():
                if not devices:
                    continue
                target = HEALTH_GROUPS[key]
                values = {
                    **body,
                    "uploads": {},
                    "workers": {
                        target: body["workers"].get(
                            target, body["workers"].get(group, 10)
                        )
                    },
                }
                initial = configure(key, values, {"devices": {target: devices}})
                db.execute(
                    "INSERT INTO profiles VALUES(?,?,?)",
                    (key, encrypt(key, initial), next_due(initial, now)),
                )
            selected = (
                feature
                if groups[feature]
                else next(key for key in groups if groups[key])
            )
            return {"saved": True, "platform": selected.removeprefix("health-")}
        if not groups[feature]:
            raise Invalid(
                "No APIC rows found. Upload a Legacy-only file under Legacy."
                if feature == "health-aci"
                else "No Legacy rows found. Upload an APIC-only file under ACI."
            )
        for key, devices in groups.items():
            if not devices:
                continue
            updated = {HEALTH_GROUPS[key]: devices}
            if key == feature:
                config = {**config, "devices": updated}
                body = {**body, "uploads": {}}
                continue
            if active(db, key):
                return {
                    "error": "Wait for both health checks to finish before replacing their inventories."
                }, 409
            other = get_config(db, key)
            if other:
                # Keep the other platform's schedule, next due time and Webex.
                other["devices"] = updated
                db.execute(
                    "UPDATE profiles SET config=? WHERE feature=?",
                    (encrypt(key, other), key),
                )
            else:
                other = configure(
                    key, {"workers": {}, "uploads": {}}, {"devices": updated}
                )
                db.execute(
                    "INSERT INTO profiles VALUES(?,?,NULL)", (key, encrypt(key, other))
                )
    config = configure(feature, body, config)
    if feature in HEALTH_GROUPS:
        other_key = next(key for key in HEALTH_GROUPS if key != feature)
        other_group = HEALTH_GROUPS[other_key]
        other_config = get_config(db, other_key)
        if other_group in body["workers"] and other_config:
            count = body["workers"][other_group]
            if type(count) is not int or not 1 <= count <= 100:
                raise Invalid("Choose 1-100 workers per platform.")
            if other_config["workers"][other_group] != count:
                if active(db, other_key):
                    raise Invalid(
                        "Wait for the other health check to finish before changing its worker count."
                    )
                other_config["workers"][other_group] = count
                db.execute(
                    "UPDATE profiles SET config=? WHERE feature=?",
                    (encrypt(other_key, other_config), other_key),
                )
    db.execute(
        "INSERT OR REPLACE INTO profiles VALUES(?,?,?)",
        (feature, encrypt(feature, config), next_due(config, now)),
    )
    return {"saved": True}


def access_request(write):
    """Accounts shared by the typed features, and the Catalyst Center device list."""
    with database(write) as db:
        saved = get_config(db, access.FEATURE)
        if not write:
            return {**access.public(saved), "directory": directory.snapshot()}
        body = request.get_json()
        action = body.get("action") if isinstance(body, dict) else None
        if action == "save":
            updated = access.configure(body, saved)
            if updated["dnac"].get("url") != saved.get("dnac", {}).get("url"):
                directory.clear()
            db.execute(
                "INSERT OR REPLACE INTO profiles VALUES(?,?,NULL)",
                (access.FEATURE, encrypt(access.FEATURE, updated)),
            )
            return {"saved": True}
        if action == "fetch":
            if not saved.get("dnac"):
                raise Invalid("Add the Catalyst Center address under Accounts first.")
            if not directory.start(saved["dnac"]):
                return {"error": "The device list is still being read."}, 409
            return {"started": True}, 202
        raise Invalid("Invalid action.")


def checked_file(config):
    return output_base("cutover", config) / cutover.CHECKED


def checked_branches(config):
    return cutover.load(checked_file(config))


def chosen_branches(config, body):
    """Saved branches named in a request."""
    saved, sites = checked_branches(config), body.get("sites")
    if not isinstance(sites, list) or not sites or any(s not in saved for s in sites):
        raise Invalid("Choose at least one saved branch.")
    return saved, sites


def stop_job(db, feature, body):
    """End a job. A cutover finishes the device it is changing, unless it is forced."""
    row = db.execute(
        """SELECT id,status,folder,result FROM runs
        WHERE feature=? AND status IN ('queued','running','aborting')""",
        (feature,),
    ).fetchone()
    if not row:
        raise Invalid("This job has already finished.")
    change = json.loads(row["result"]).get("request", {})
    if (
        row["status"] == "running"
        and change.get("mode") in cutover.MODES
        and body.get("force") is not True
    ):
        folder = checked_folder(row["folder"])
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "stop").touch()
        return {"stopping": True}, 202
    status = "aborted" if row["status"] == "queued" else "aborting"
    db.execute(
        "UPDATE runs SET status=?,finished=?,result=? WHERE id=?",
        (
            status,
            time.time(),
            json.dumps({"error": "Stopped by an administrator."}),
            row["id"],
        ),
    )
    return {"stopping": True}, 202


def execute_cutover(db, config, body, now):
    if db.execute(
        "SELECT 1 FROM runs WHERE status IN ('queued','running','aborting')"
    ).fetchone():
        return {"error": "Wait until no other automation job is active."}, 409
    try:
        change = cutover.approve(checked_branches(config), body)
    except ValueError as exc:
        raise Invalid(str(exc)) from exc
    actor = request.headers.get("X-Actor", "Admin")
    name = unquote(request.headers.get("X-Actor-Name", "")) or actor
    identifier = enqueue(db, "cutover", config, actor, now)
    db.execute(
        "UPDATE runs SET result=? WHERE id=?",
        (
            json.dumps({"request": {**change, "by": name, "expires": now + 300}}),
            identifier,
        ),
    )
    return {"id": identifier}, 202


@app.route("/work", methods=["GET", "POST"])
def work():
    expected = "Bearer " + key("http").hex()
    if not hmac.compare_digest(
        request.headers.get("Authorization", "").encode(), expected.encode()
    ):
        return {"error": "Unauthorized"}, 401
    feature = request.args.get("feature")
    if feature == "branch-template":
        from branch import handle_request

        return handle_request(database, encrypt, decode)
    if feature == "pm":
        from pm.projects import handle_request

        return handle_request(database, encrypt, decode, active, artifact)
    if feature == access.FEATURE:
        return access_request(request.method == "POST")
    if feature not in FORMATS:
        raise Invalid("Unknown feature.")
    write = request.method == "POST"
    with database(write) as db:
        if not write and "file" in request.args:
            return file_response(db, feature)
        profile = db.execute(
            "SELECT * FROM profiles WHERE feature=?", (feature,)
        ).fetchone()
        config = decode(feature, profile["config"]) if profile else {}
        if write:
            stop = request.get_json()
            if isinstance(stop, dict) and stop.get("action") == "stop":
                return stop_job(db, feature, stop)
            if active(db, feature):
                return {
                    "error": "Wait for this job to finish before making changes."
                }, 409
            body = request.get_json()
            now = time.time()
            if not isinstance(body, dict):
                raise Invalid("Invalid action.")
            if body.get("action") == "save" or (
                feature in HEALTH_GROUPS and body.get("action") == "setup-health"
            ):
                return save_profiles(db, feature, body, config, now)
            if body.get("action") == "run-both" and feature in HEALTH_GROUPS:
                other = next(key for key in HEALTH_GROUPS if key != feature)
                other_config = get_config(db, other)
                if not config or not other_config:
                    raise Invalid(
                        "Upload a CSV with both APIC and Legacy devices first."
                    )
                if active(db, other):
                    return {"error": "Wait for both health checks to finish."}, 409
                actor = request.headers.get("X-Actor", "Admin")
                return {
                    "id": enqueue(db, feature, config, actor, now),
                    "otherId": enqueue(db, other, other_config, actor, now),
                }, 202
            if feature == "cutover" and body.get("action") == "forget":
                saved, sites = chosen_branches(config, body)
                left = {s: b for s, b in saved.items() if s not in sites}
                cutover.store(checked_file(config), left)
                return {"saved": True}
            if feature == "cutover" and body.get("action") == "check-again":
                saved, sites = chosen_branches(config, body)
                if not get_config(db, access.FEATURE).get("accounts"):
                    raise Invalid("Add a sign-in account first. Choose Accounts.")
                actor = request.headers.get("X-Actor", "Admin")
                identifier = enqueue(db, feature, config, actor, now)
                again = {
                    "mode": "check",
                    "sites": sites,
                    "names": {s: saved[s]["name"] for s in sites},
                }
                db.execute(
                    "UPDATE runs SET result=? WHERE id=?",
                    (json.dumps({"request": again}), identifier),
                )
                return {"id": identifier}, 202
            if body.get("action") == "run" and feature in access.TARGETS:
                if "targets" in body or not profile:
                    # Running keeps the typed list for the next visit and schedule.
                    fields = ("targets", "source", "discover")
                    typed = {k: body[k] for k in fields if k in body}
                    config = configure(feature, typed, config)
                    due = profile["due"] if profile else None
                    db.execute(
                        "INSERT OR REPLACE INTO profiles VALUES(?,?,?)",
                        (feature, encrypt(feature, config), due),
                    )
                access.prepare(feature, config, get_config(db, access.FEATURE))
            elif body.get("action") == "run" and not profile:
                raise Invalid("Save settings before running.")
            if body.get("action") == "run":
                return {
                    "id": enqueue(
                        db,
                        feature,
                        config,
                        request.headers.get("X-Actor", "Admin"),
                        now,
                    )
                }, 202
            if body.get("action") == "execute" and feature == "cutover" and profile:
                return execute_cutover(db, config, body, now)
            raise Invalid("Save settings before running.")
        health = {}
        if feature in HEALTH_GROUPS:
            other = next(key for key in HEALTH_GROUPS if key != feature)
            other_config = get_config(db, other)
            health = dict(
                healthWorkers={
                    HEALTH_GROUPS[k]: v.get("workers", {}).get(HEALTH_GROUPS[k], 10)
                    for k, v in [(feature, config), (other, other_config)]
                },
                healthCounts={
                    key: len(value.get("devices", {}).get(HEALTH_GROUPS[key], []))
                    for key, value in [(feature, config), (other, other_config)]
                },
                otherBusy=bool(active(db, other)),
            )
        page = max(0, request.args.get("page", 0, type=int))
        months = []
        month = request.args.get("month")
        if month:
            months, month, history = monthly_history(db, feature, month)
        else:
            history = db.execute(
                """SELECT id,created,finished,status,actor FROM runs WHERE feature=?
                ORDER BY created DESC LIMIT 51 OFFSET ?""",
                (feature, page * 50),
            ).fetchall()
        identifier = request.args.get("id") or (history[0]["id"] if history else "")
        selected = db.execute(
            "SELECT * FROM runs WHERE feature=? AND id=?", (feature, identifier)
        ).fetchone()
        detail = None
        if selected:
            detail = {
                **json.loads(selected["result"]),
                "id": identifier,
                "status": selected["status"],
                "folder": selected["folder"],
                "created": selected["created"],
            }
            if selected["status"] == "running":
                path = Path(selected["folder"]) / "progress.json"
                detail["progress"] = cutover.load(path) or None
        return dict(
            **health,
            accounts=bool(get_config(db, access.FEATURE).get("accounts")),
            execution=feature == "cutover" and cutover.enabled(),
            saved=(
                list(checked_branches(config).values()) if feature == "cutover" else []
            ),
            settings=public_settings(feature, config),
            configured=bool(profile),
            due=profile["due"] if profile else None,
            zone=ZONE,
            formats=FORMATS[feature],
            roots=roots(),
            busy=bool(active(db, feature)),
            months=months,
            month=month,
            history=history if months else [dict(r) for r in history[:50]],
            more=not months and len(history) > 50,
            selected=detail,
        )


def monthly_history(db, feature, month):
    zone = ZoneInfo(ZONE)
    # Seek to the last run before each month using the feature/created index.
    bounds = {}
    end = float("inf")
    while True:
        row = db.execute(
            "SELECT created FROM runs WHERE feature=? AND created<? ORDER BY created DESC LIMIT 1",
            (feature, end),
        ).fetchone()
        if not row:
            break
        local = datetime.fromtimestamp(row["created"], zone)
        start = datetime(local.year, local.month, 1, tzinfo=zone).timestamp()
        bounds[local.strftime("%Y-%m")] = (start, end)
        end = start
    if not bounds:
        return [], "", []
    if month not in bounds:
        month = next(iter(bounds))
    history = []
    for row in db.execute(
        "SELECT id,created,status FROM runs WHERE feature=? AND created>=? AND created<? ORDER BY created DESC",
        (feature, *bounds[month]),
    ):
        day = datetime.fromtimestamp(row["created"], zone).day
        history.append(dict(row, week=min(4, (day - 1) // 7 + 1)))
    return list(bounds), month, history


if __name__ == "__main__":
    os.umask(0o077)
    if len(sys.argv) == 2:
        threading.Thread(target=watch_abort, args=(sys.argv[1],), daemon=True).start()
        run_job(sys.argv[1])
    else:
        from waitress import serve

        initialize()
        threading.Thread(target=worker, daemon=True).start()
        serve(
            app,
            host=os.getenv("AUTOMATION_BIND", "127.0.0.1"),
            port=8091,
            max_request_body_size=32 * 1024 * 1024,
        )
