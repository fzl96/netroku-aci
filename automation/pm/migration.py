"""Portable PM snapshots. Never restore file paths, logins or database IDs from input."""

import json
import re
import shutil
import time
import uuid
from io import BytesIO
from tempfile import TemporaryFile
from zipfile import ZipFile, BadZipFile
from flask import request, send_file
from PIL import Image
import settings
from settings import Invalid
from pm.projects import REPORT_VALUES, MANUAL, folder, photo_path
from pm.report import template_path, generic_template, validate_template

MB = 1024**2
LIMIT = 2048 * MB
INDEX = "netroku-pm.json"
COLUMNS = ("hostname", "ip", "pn", "sn", "location", "rack", "ru")


def paths(base, source, key, index):
    for slot in ("front", "back", *MANUAL):
        path = photo_path(base, key, slot)
        yield f"{index}/uploads/{path.name}", path
    if source:
        for slot in MANUAL:
            path = source / key / (slot + ".png")
            if path.resolve() != path:
                raise Invalid("Unsafe evidence path.")
            yield f"{index}/collection/{path.name}", path


def snapshot(config, base, jobs):
    latest = next((j for j in jobs if j.get("summary")), None)
    source = base / latest["id"] if latest else None
    records = []
    for d in config["devices"]:
        record = {k: d[k] for k in COLUMNS}
        record["overrides"] = {
            k: v for k, v in d.get("overrides", {}).items() if k in REPORT_VALUES
        }
        stats = latest["summary"].get(d["id"]) if latest else None
        if stats:
            record["stats"] = {
                k: stats[k]
                for k in (*REPORT_VALUES, "state", "missing", "combined_environment")
                if k in stats
            }
        records.append(record)
    manifest = json.dumps(
        dict(version=1, name=config["name"], devices=records)
    ).encode()
    if len(manifest) > 8 * MB:
        raise Invalid("Project metadata exceeds 8 MiB.")
    temp = TemporaryFile()
    try:
        with ZipFile(temp, "w") as z:
            z.writestr(INDEX, manifest)
            template = template_path(base)
            z.writestr(
                "template.docx",
                template.read_bytes() if template else generic_template().getvalue(),
            )
            for i, d in enumerate(config["devices"], 1):
                for name, path in paths(base, source, d["id"], i):
                    if path.is_file():
                        if temp.tell() + path.stat().st_size > LIMIT:
                            raise Invalid("Project exceeds the 2 GiB migration limit.")
                        z.write(path, name)
        if temp.tell() > LIMIT:
            raise Invalid("Project exceeds the 2 GiB migration limit.")
        temp.seek(0)
        return send_file(
            temp,
            as_attachment=True,
            download_name="pm-evidence.zip",
            mimetype="application/zip",
            conditional=False,
        )
    except Exception:
        temp.close()
        raise


def upload_path(token):
    if not isinstance(token, str) or not re.fullmatch("[0-9a-f]{32}", token):
        raise Invalid("Invalid upload ID.")
    return settings.DATA / ("restore-" + token + ".part")


def chunk():
    offset = request.args.get("chunk", type=int)
    token = request.args.get("upload") or uuid.uuid4().hex
    path = upload_path(token)
    data = request.get_data()
    if (
        offset is None
        or offset < 0
        or not 0 < len(data) <= 4 * MB
        or offset + len(data) > LIMIT
    ):
        raise Invalid("Invalid migration chunk.")
    if offset == 0:
        for old in settings.DATA.glob("restore-*.part"):
            if time.time() - old.stat().st_mtime > 86400:
                old.unlink(missing_ok=True)
    elif not path.is_file() or path.stat().st_size != offset:
        raise Invalid("Upload interrupted. Select the archive again.")
    with path.open("xb" if offset == 0 else "ab") as f:
        f.write(data)
    return {"upload": token}


def clean(values, keys):
    if not isinstance(values, dict) or any(
        k not in keys or not isinstance(v, str) or len(v) > 4096 or not v.isprintable()
        for k, v in values.items()
    ):
        raise Invalid("Invalid PM metadata.")
    return values


def unpack(z, base, source):
    files = set(z.namelist())
    if (
        INDEX not in files
        or "template.docx" not in files
        or len(files) != len(z.infolist())
        or sum(f.file_size for f in z.infolist()) > LIMIT
    ):
        raise Invalid("Choose an intact Netroku evidence ZIP.")
    if (
        z.getinfo(INDEX).file_size > 8 * MB
        or z.getinfo("template.docx").file_size > 32 * MB
    ):
        raise Invalid("Oversized migration metadata or template.")
    data = json.loads(z.read(INDEX))
    if (
        not isinstance(data, dict)
        or data.get("version") != 1
        or not isinstance(data.get("devices"), list)
        or len(data["devices"]) > 10000
    ):
        raise Invalid("Unsupported PM archive version or device list.")
    title = data.get("name")
    if (
        not isinstance(title, str)
        or not title.strip()
        or not title.isprintable()
        or len(title) > 100
    ):
        raise Invalid("Invalid project name.")
    template = z.read("template.docx")
    validate_template(template)
    (base / "project-template.docx").write_bytes(template)
    files.difference_update((INDEX, "template.docx"))
    items = []
    summary = {}
    for i, d in enumerate(data["devices"], 1):
        key = uuid.uuid4().hex
        item = clean({k: d[k] for k in COLUMNS}, COLUMNS)
        if not item["hostname"].strip() or len(item["hostname"]) > 120:
            raise Invalid("Invalid device hostname.")
        item.update(
            id=key, no=str(i), overrides=clean(d.get("overrides", {}), REPORT_VALUES)
        )
        items.append(item)
        if "stats" in d:
            stats = d["stats"]
            missing = stats.pop("missing", [])
            combined = stats.pop("combined_environment", False)
            if (
                not isinstance(missing, list)
                or any(m not in MANUAL for m in missing)
                or not isinstance(combined, bool)
            ):
                raise Invalid("Invalid collection metadata.")
            summary[key] = dict(
                clean(stats, (*REPORT_VALUES, "state")),
                missing=missing,
                combined_environment=combined,
            )
        (base / "devices" / key).mkdir(parents=True)
        for name, path in paths(base, source, key, i):
            if name not in files:
                continue
            files.remove(name)
            if z.getinfo(name).file_size > 32 * MB:
                raise Invalid("Oversized evidence image.")
            raw = z.read(name)
            with Image.open(BytesIO(raw), formats=("PNG",)) as img:
                if img.width * img.height > 40000000:
                    raise Invalid("Oversized evidence image.")
                img.verify()
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_bytes(raw)
    if files:
        raise Invalid("Unexpected archive contents.")
    if summary:
        source.mkdir(exist_ok=True)
        (source / "summary.json").write_text(json.dumps(summary), encoding="utf8")
    return dict(name=title[:89] + " (restored)", devices=items, logins={}), summary


def restore(database, encrypt, body):
    path = upload_path(body.get("upload"))
    if body["action"] == "discard":
        path.unlink(missing_ok=True)
        return {"discarded": True}
    if not path.is_file() or path.stat().st_size != body.get("size"):
        raise Invalid("Incomplete upload.")
    project = uuid.uuid4().hex
    key = "pm:" + project
    base = folder(project)
    source = base / uuid.uuid4().hex
    base.mkdir(parents=True)
    try:
        try:
            with ZipFile(path) as z:
                config, summary = unpack(z, base, source)
        except (
            BadZipFile,
            TypeError,
            KeyError,
            AttributeError,
            ValueError,
            RuntimeError,
            OSError,
            Image.DecompressionBombError,
        ) as exc:
            raise Invalid("Invalid evidence ZIP. Use a Netroku export.") from exc
        with database(True) as db:
            db.execute(
                "INSERT INTO profiles(feature,config) VALUES(?,?)",
                (key, encrypt(key, config)),
            )
            if summary:
                now = time.time()
                db.execute(
                    "INSERT INTO runs(id,feature,created,actor,status,folder,result,finished) VALUES(?,?,?,?,?,?,?,?)",
                    (
                        source.name,
                        key,
                        now,
                        request.headers.get("X-Actor", "Admin"),
                        "success",
                        str(source),
                        json.dumps(dict(action="restore", summary=summary)),
                        now,
                    ),
                )
        return {"id": project}, 201
    except Exception:
        shutil.rmtree(base, ignore_errors=True)
        raise
    finally:
        path.unlink(missing_ok=True)
