"""Project-scoped PM evidence and report jobs on the shared automation queue."""

import json
import shutil
import time
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from flask import request, send_file
from settings import Invalid, ZONE, roots
from pm.inventory import devices, match_credentials
from pm.photos import normalize, save_photo

MANUAL = (
    "show_version",
    "show_version_gui",
    "ping_gw",
    "ip_int_br",
    "proc_cpu",
    "disk_usage",
    "environment_power",
    "show_logg",
)


def folder(project_id):
    root = Path(roots()[0]) / "pm"
    path = root / project_id
    if path.parent != root or path.resolve() != path:
        raise Invalid("PM directory unavailable.")
    return path


def photo_path(base, device_id, side):
    name = side if side in MANUAL else "physical-" + side
    path = base / "devices" / device_id / f"{name}.png"
    if path.resolve() != path:
        raise Invalid("Device directory unavailable.")
    return path


def create(db, body, encrypt):
    title = body.get("name")
    if (
        not isinstance(title, str)
        or not title.strip()
        or len(title) > 100
        or not title.isprintable()
    ):
        raise Invalid("Enter a project name of 1–100 characters.")
    items = devices(body.get("inventory"))
    project_id = uuid.uuid4().hex
    key = "pm:" + project_id
    config = {"name": title.strip(), "devices": items, "logins": {}}
    base = folder(project_id)
    base.mkdir(parents=True)
    try:
        for item in items:
            (base / "devices" / item["id"]).mkdir(parents=True)
        db.execute(
            "INSERT INTO profiles(feature,config) VALUES(?,?)",
            (key, encrypt(key, config)),
        )
    except Exception:
        shutil.rmtree(base, ignore_errors=True)
        raise
    return {"id": project_id}, 201


def history(db, key):
    jobs = []
    for row in db.execute(
        "SELECT id,status,created,result FROM runs WHERE feature=? ORDER BY created DESC",
        (key,),
    ):
        local = datetime.fromtimestamp(row["created"], ZoneInfo(ZONE))
        info = json.loads(row["result"])
        jobs.append(
            dict(
                id=row["id"],
                created=row["created"],
                month=local.strftime("%Y-%m"),
                week=min(4, (local.day - 1) // 7 + 1),
                status=row["status"],
                **{
                    k: info[k]
                    for k in ("action", "files", "error", "summary")
                    if k in info
                },
            )
        )
    return jobs


def delete_project(db, key, base):
    # Move aside the project before committing so a database failure can restore it.
    staged = base.with_name(".deleting-" + base.name)
    moved = base.is_dir()
    if moved:
        base.rename(staged)
    try:
        db.execute("DELETE FROM runs WHERE feature=?", (key,))
        db.execute("DELETE FROM profiles WHERE feature=?", (key,))
        db.commit()
    except Exception:
        if moved:
            staged.rename(base)
        raise
    if moved:
        try:
            shutil.rmtree(staged)
        except OSError:
            return {
                "deleted": True,
                "cleanupWarning": f"Some files remain in {staged.name} in PM storage.",
            }
    return {"deleted": True}


def describe(config, base, jobs):
    latest = next((job for job in jobs if job.get("summary")), None)
    summary = latest["summary"] if latest else {}
    items = []
    for device in config["devices"]:
        key = device["id"]
        item = {
            **device,
            "ready": key in config["logins"],
            "ambiguous": key in config.get("ambiguous", []),
            "stats": summary.get(key),
        }
        item["manual"] = {}
        for side in ("front", "back", *MANUAL):
            path = photo_path(base, key, side)
            target = item["manual"] if side in MANUAL else item
            target[side] = str(path.stat().st_mtime_ns) if path.is_file() else ""
        items.append(item)
    for job in jobs:
        job.pop("summary", None)
    from pm.report import template_path

    template = template_path(base)
    return dict(
        template=template.name if template else "device.docx",
        name=config["name"],
        devices=items,
        jobs=jobs,
        workers=config.get("workers", 5),
        zone=ZONE,
    )


def handle_request(database, encrypt, decode, active, artifact):
    args = request.args
    write = request.method == "POST"
    side = args.get("photo")
    template = "template" in args
    if side is not None and (side not in ("front", "back", *MANUAL) or template):
        raise Invalid("Choose a valid photo or evidence slot.")
    normalized = None
    if write and side:
        normalized = normalize(request.get_data(), args.get("ext", "").lower())
    if write and template:
        from pm.report import validate_template

        validate_template(request.get_data())
    body = request.get_json() if write and not side and not template else {}
    if not isinstance(body, dict):
        raise Invalid("Invalid project request.")
    action = body.get("action")
    with database(write) as db:
        if write and action == "create":
            return create(db, body, encrypt)
        project_id = args.get("project")
        if not project_id and not write:
            projects = []
            for row in db.execute(
                "SELECT feature,config FROM profiles WHERE feature LIKE 'pm:%' ORDER BY rowid DESC"
            ):
                config = decode(row["feature"], row["config"])
                projects.append(
                    dict(
                        id=row["feature"][3:],
                        name=config["name"],
                        count=len(config["devices"]),
                    )
                )
            return {"projects": projects}
        key = "pm:" + (project_id or "")
        row = db.execute(
            "SELECT config FROM profiles WHERE feature=?", (key,)
        ).fetchone()
        if not row:
            raise Invalid("Unknown PM project.")
        base = folder(project_id)
        if write and active(db, key):
            return {"error": "Wait for the current PM job to finish."}, 409
        if write and action == "delete":
            return delete_project(db, key, base)
        custom = base / "project-template.docx"
        if template:
            from pm.report import generic_template, template_path

            if write:
                save_photo(custom, request.get_data())
                return {"saved": True}
            path = template_path(base)
            return send_file(
                path or generic_template(),
                download_name=path.name if path else "device.docx",
                as_attachment=True,
                conditional=False,
            )
        if write and action == "reset-template":
            custom.unlink(missing_ok=True)
            return {"saved": True}
        if write and action == "clear-evidence":
            side = body.get("slot")
            if side not in MANUAL:
                raise Invalid("Choose a manual evidence slot.")
        config = decode(key, row["config"])
        if side:
            device_id = args.get("device")
            if not any(d["id"] == device_id for d in config["devices"]):
                raise Invalid("Unknown device.")
            path = photo_path(base, device_id, side)
            if action == "clear-evidence":
                path.unlink(missing_ok=True)
                return {"saved": True}
            if write:
                save_photo(path, normalized)
                return {"version": str(path.stat().st_mtime_ns)}
            if not path.is_file():
                raise Invalid("Photo unavailable.")
            return send_file(path, mimetype="image/png", conditional=False)
        if not write and "file" in args:
            return send_file(
                artifact(db, key, args.get("id"), args.get("file", type=int)),
                as_attachment=True,
                conditional=False,
            )
        jobs = history(db, key)
        if not write:
            return describe(config, base, jobs)
        if action == "credentials":
            config["logins"], config["ambiguous"] = match_credentials(
                body.get("credentials"), config["devices"]
            )
        elif action in ("collect", "report"):
            if action == "collect":
                if not config["logins"]:
                    raise Invalid("Add a matching credentials CSV first.")
                workers = body.get("workers")
                if type(workers) != int or not 1 <= workers <= 15:
                    raise Invalid("Choose 1–15 workers.")
                config["workers"] = workers
            config["action"] = action
            config["source"] = next(
                (job["id"] for job in jobs if job.get("summary")), None
            )
            job_id = uuid.uuid4().hex
            db.execute(
                """INSERT INTO runs(id,feature,created,actor,status,folder,result)
                        VALUES(?,?,?,?,'queued',?,?)""",
                (
                    job_id,
                    key,
                    time.time(),
                    request.headers.get("X-Actor", "Admin"),
                    str(base / job_id),
                    json.dumps({"action": action}),
                ),
            )
        else:
            raise Invalid("Unknown PM action.")
        db.execute(
            "UPDATE profiles SET config=? WHERE feature=?", (encrypt(key, config), key)
        )
        return {"saved": True}


def execute_job(config, out):
    out.mkdir()
    if config["action"] == "report":
        from pm.report import render

        source = out.parent / config["source"] if config.get("source") else None
        render(config, source, out)
        return {"status": "success", "action": "report", "files": ["PM-report.docx"]}

    from pm.capture import capture

    def process(pair):
        key, login = pair
        try:
            return key, capture(login, out / key)
        except Exception:
            return key, {"state": "Failed"}

    with ThreadPoolExecutor(max_workers=config["workers"]) as pool:
        summary = dict(pool.map(process, config["logins"].items()))
    (out / "summary.json").write_text(json.dumps(summary), encoding="utf8")
    archive = shutil.make_archive(str(out.parent / out.name), "zip", root_dir=out)
    Path(archive).replace(out / "evidence.zip")
    states = {item["state"] for item in summary.values()}
    status = (
        "success"
        if states == {"Collected"}
        else "partial" if states.intersection({"Collected", "Partial"}) else "failed"
    )
    return {
        "status": status,
        "action": "collect",
        "files": ["evidence.zip"],
        "summary": summary,
    }
