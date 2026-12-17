"""Branch templates and immutable text exports for Netroku Automation."""

import ipaddress
import re
import sqlite3
import time
import uuid
from datetime import datetime
from urllib.parse import unquote
from zoneinfo import ZoneInfo

from flask import request, send_file
import settings
from settings import Invalid, ZONE

TOKEN = re.compile(r"<<([^<>\r\n]*)>>")
PREFIX = re.compile(r"<<[ \t]*IP-LAN[ \t]*>>\.\d")
MAX_OUTPUT = 4 * 1024 * 1024


def field(value, label, limit=120, optional=False):
    if not isinstance(value, str) or any(ord(ch) < 32 for ch in value):
        raise Invalid(f"Enter one line for {label}.")
    value = value.strip()
    if not optional and not value:
        raise Invalid(f"Enter {label}.")
    if len(value) > limit or "<<" in value or ">>" in value:
        raise Invalid(f"Check {label} for placeholder markers or excessive length.")
    return value


def template(db, identifier, decode):
    row = db.execute(
        "SELECT * FROM branch_templates WHERE id=?", (identifier,)
    ).fetchone()
    if not row:
        raise Invalid("Template unavailable. Refresh the template list.")
    return dict(
        id=identifier,
        name=row["name"],
        revision=row["revision"],
        **decode("branch:" + identifier, row["config"]),
    )


def save_template(db, body, encrypt):
    name = field(body.get("name"), "a template name")
    text = body.get("text")
    if (
        not isinstance(text, str)
        or not text.strip()
        or "\x00" in text
        or "\ufffd" in text
        or len(text.encode()) > 1024 * 1024
    ):
        raise Invalid("Use a nonempty UTF-8 text template up to 1 MiB.")
    keys = list(dict.fromkeys(match[1].strip() for match in TOKEN.finditer(text)))
    leftover = TOKEN.sub("", text)
    if (
        "<<" in leftover
        or ">>" in leftover
        or "" in keys
        or len(keys) > 500
        or any(len(k) > 120 for k in keys)
    ):
        raise Invalid("Use up to 500 named <<variables>> with 1–120 characters each.")
    fields = body.get("fields")
    if (
        not isinstance(fields, list)
        or any(not isinstance(f, dict) for f in fields)
        or [f.get("key") for f in fields] != keys
    ):
        raise Invalid("Check the detected variables before saving.")
    parameters = []
    for f in fields:
        source = f.get("source", "manual")
        if source not in ("manual", "branch", "ip"):
            raise Invalid("Choose a valid parameter source.")
        if f["key"] == "IP-LAN" and PREFIX.search(text) and source != "manual":
            raise Invalid("Use manual entry for the LAN prefix.")
        parameters.append(
            dict(
                key=f["key"],
                label=field(f.get("label"), "a display label"),
                source=source,
            )
        )
    identifier = body.get("id") or uuid.uuid4().hex
    if not isinstance(identifier, str):
        raise Invalid("Invalid template.")
    blob = encrypt("branch:" + identifier, dict(text=text, fields=parameters))
    values = (name, time.time(), len(keys), blob, identifier)
    try:
        if body.get("id"):
            revision = body.get("revision")
            if (
                type(revision) is not int
                or not db.execute(
                    """UPDATE branch_templates SET name=?,updated=?,count=?,config=?,revision=revision+1
                   WHERE id=? AND revision=?""",
                    (*values, revision),
                ).rowcount
            ):
                return {
                    "error": "This template changed. Reopen Settings to load its latest version."
                }, 409
        else:
            db.execute(
                "INSERT INTO branch_templates(name,updated,count,config,id,revision) VALUES(?,?,?,?,?,1)",
                values,
            )
    except sqlite3.IntegrityError:
        raise Invalid("Choose a unique template name.") from None
    return {"id": identifier}


def render(item, body):
    branch = field(body.get("branch"), "the branch name")
    ip = field(body.get("ip"), "the branch IP")
    try:
        ipaddress.ip_address(ip)
    except ValueError:
        raise Invalid("Enter a valid branch IP address.") from None
    supplied = body.get("values")
    if not isinstance(supplied, dict):
        raise Invalid("Fill in the template parameters.")
    values = {}
    for f in item["fields"]:
        key = f["key"]
        value = {"branch": branch, "ip": ip, "manual": supplied.get(key)}[f["source"]]
        values[key] = field(value, f["label"], 4096)
    if PREFIX.search(item["text"]):
        try:
            ipaddress.IPv4Address(values["IP-LAN"] + ".0")
        except ValueError:
            raise Invalid("Enter three LAN IP octets, for example 192.0.2.") from None

    remaining = MAX_OUTPUT

    def replace(match):
        nonlocal remaining
        value = values[match[1].strip()]
        remaining -= len(value.encode())
        if remaining < 0:
            raise Invalid("Generated configuration exceeds 4 MiB.")
        return value

    text = TOKEN.sub(replace, item["text"])
    if len(text.encode()) > MAX_OUTPUT:
        raise Invalid("Generated configuration exceeds 4 MiB.")
    return branch, ip, text


def directory():
    path = settings.DATA / "results" / "branch-template"
    if path.resolve() != path:
        raise Invalid("Check the branch configuration storage directory.")
    return path


def generate(db, body, decode, identifier):
    existing = db.execute(
        "SELECT * FROM branch_files WHERE id=?", (identifier,)
    ).fetchone()
    if existing:
        return dict(existing)
    item = template(db, field(body.get("id"), "a template"), decode)
    if body.get("revision") != item["revision"]:
        return {"error": "The template changed. Reopen it before generating."}, 409
    branch, ip, text = render(item, body)
    created = time.time()
    stamp = datetime.fromtimestamp(created, ZoneInfo(ZONE)).strftime("%Y%m%d-%H%M%S")
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", branch).strip("-")[:60] or "branch"
    filename = f"branch-{slug}-{stamp}-{identifier[:12]}.txt"
    record = dict(
        id=identifier,
        templateId=item["id"],
        template=item["name"],
        revision=item["revision"],
        branch=branch,
        ip=ip,
        engineer=field(body.get("engineer", ""), "engineer", optional=True),
        requester=field(body.get("requester", ""), "requester", optional=True),
        account=unquote(request.headers.get("X-Actor-Name", ""))
        or request.headers.get("X-Actor", "Admin"),
        created=created,
        filename=filename,
    )
    db.execute(
        """INSERT INTO branch_files(id,templateId,template,revision,branch,ip,engineer,requester,account,created,filename)
                  VALUES(:id,:templateId,:template,:revision,:branch,:ip,:engineer,:requester,:account,:created,:filename)""",
        record,
    )
    folder = directory()
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = folder / filename
    stream = path.open("x", encoding="utf-8", newline="")
    try:
        with stream:
            stream.write(text)
        db.commit()
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return record, 201


def file_path(filename):
    folder = directory()
    path = folder / filename
    if (
        path.resolve() != path
        or path.parent != folder
        or not re.fullmatch(r"branch-[A-Za-z0-9_-]+\.txt", filename)
    ):
        raise Invalid("Invalid configuration path.")
    return path


def delete_item(db, body):
    identifier = body.get("id")
    if not isinstance(identifier, str) or not re.fullmatch("[a-f0-9]{32}", identifier):
        raise Invalid("Invalid selection.")
    if body["action"] == "delete-template":
        revision = body.get("revision")
        if (
            type(revision) is not int
            or not db.execute(
                "DELETE FROM branch_templates WHERE id=? AND revision=?",
                (identifier, revision),
            ).rowcount
        ):
            return {
                "error": "Template changed or already deleted. Refresh Templates."
            }, 409
        return {"deleted": True}

    row = db.execute(
        "SELECT filename FROM branch_files WHERE id=?", (identifier,)
    ).fetchone()
    if not row or row["filename"] != body.get("filename"):
        return {
            "error": "History entry changed or already deleted. Refresh History."
        }, 409
    path = file_path(row["filename"])
    db.execute("DELETE FROM branch_files WHERE id=?", (identifier,))
    try:
        # Keep the small text export available for rollback until SQLite commits.
        content = path.read_bytes() if path.exists() else None
        path.unlink(missing_ok=True)
    except OSError as exc:
        raise Invalid(
            "Cannot remove the file. Check storage permissions and close any open copies."
        ) from exc
    try:
        db.commit()
    except sqlite3.Error:
        if content is not None:
            with path.open("xb") as stream:
                stream.write(content)
        raise
    return {"deleted": True}


def get_data(db, decode):
    args = request.args
    if "template" in args:
        return template(db, args["template"], decode)
    if "file" in args:
        row = db.execute(
            "SELECT * FROM branch_files WHERE id=?", (args["file"],)
        ).fetchone()
        if not row:
            raise Invalid("Unknown branch configuration.")
        path = file_path(row["filename"])
        if not path.is_file():
            raise Invalid("Saved configuration unavailable. Check storage.")
        if "download" in args:
            return send_file(
                path, mimetype="text/plain", as_attachment=True, conditional=False
            )
        return dict(record=dict(row), text=path.read_bytes().decode("utf-8"))
    templates = db.execute(
        "SELECT id,name,revision,count,updated FROM branch_templates ORDER BY name COLLATE NOCASE"
    )
    page = max(0, min(10000000, args.get("page", 0, type=int)))
    query = args.get("search", "").strip()[:120]
    chosen = args.get("filter", "")
    rows = db.execute(
        """SELECT * FROM branch_files WHERE (?='' OR templateId=?)
        AND instr(lower(branch || ' ' || ip || ' ' || template || ' ' || engineer || ' ' || requester || ' ' || account),lower(?))>0
        ORDER BY created DESC LIMIT 51 OFFSET ?""",
        (chosen, chosen, query, page * 50),
    ).fetchall()
    return dict(
        templates=[dict(t) for t in templates],
        history=[dict(r) for r in rows[:50]],
        more=len(rows) > 50,
        zone=ZONE,
    )


def handle_request(database, encrypt, decode):
    with database(request.method == "POST") as db:
        if request.method == "GET":
            return get_data(db, decode)
        body = request.get_json()
        if isinstance(body, dict):
            if body.get("action") in ("delete-template", "delete-file"):
                return delete_item(db, body)
            if body.get("action") == "save":
                return save_template(db, body, encrypt)
            if body.get("action") == "generate":
                identifier = body.get("requestId")
                if not isinstance(identifier, str) or not re.fullmatch(
                    "[a-f0-9]{32}", identifier
                ):
                    raise Invalid("Invalid generation request.")
                return generate(db, body, decode, identifier)
        raise Invalid("Choose a valid template action.")
