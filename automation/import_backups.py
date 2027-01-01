"""Read-only source traversal and resumable upload of Netroku historical backups."""

import argparse
import base64
import fcntl
import hashlib
import ipaddress
import json
import os
import re
import sqlite3
import sys
import time
import uuid
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

ZONE = ZoneInfo("Asia/Jakarta")
DAY = re.compile(r"(\d{4}-\d{2}-\d{2})_BACKUP-CONFIG")
HEADER = re.compile(rb"(?m)^### Command:[ \t]*([^\r\n]+)\r?\n")
MIB = 1024 * 1024


def sha(data):
    return hashlib.sha256(data).hexdigest()


def paths(root, day=None, site=None, exclude_sites=()):
    for folder in sorted(root.iterdir()):
        match = DAY.fullmatch(folder.name)
        if (
            not match
            or (day and match[1] != day)
            or folder.is_symlink()
            or not folder.is_dir()
        ):
            continue
        date.fromisoformat(match[1])
        for group in sorted(folder.iterdir()):
            if (
                (site and group.name != site)
                or group.name in exclude_sites
                or group.is_symlink()
                or not group.is_dir()
            ):
                continue
            for path in sorted(group.iterdir()):
                if not path.is_symlink() and path.is_file():
                    yield path


def signature(st):
    return f"{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}:{st.st_ctime_ns}"


def batches(files):
    group = []
    size = 0
    for path in files:
        try:
            st = path.stat()
        except OSError:
            st = None
        length = st.st_size if st else 0
        if group and (
            group[0][0].suffix.lower() != path.suffix.lower()
            or group[0][0].parent != path.parent
            or len(group) >= 16
            or size + length > 8 * MIB
        ):
            yield group
            group = []
            size = 0
        group.append((path, st))
        size += length
    if group:
        yield group


def classify(raw):
    if re.search(
        rb"(?im)^\s*%\s*(invalid|ambiguous|incomplete|unrecognized)", raw[:2048]
    ):
        return "unsupported"
    if (
        not raw.strip()
        or re.search(
            rb"(?im)permission denied|authorization failed|\[NETROKU COMMAND ERROR\]|--\s*More\s*--",
            raw[:2048],
        )
        or b"--More--" in raw
    ):
        return "failed"
    return "success"


def parse(path, st, source):
    if not st or not 0 < st.st_size <= 64 * MIB:
        raise ValueError("missing, empty or over 64 MiB")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
        raw = stream.read(st.st_size + 1)
        if (
            signature(os.fstat(stream.fileno())) != signature(st)
            or len(raw) != st.st_size
        ):
            raise ValueError("file changed during read")
    folder, site, filename = path.parts[-3:]
    day = folder[:10]
    modified = datetime.fromtimestamp(st.st_mtime, ZONE)
    collected = None
    if modified.date().isoformat() == day:
        collected = (
            modified.astimezone(UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z")
        )
    relative = f"{folder}/{site}/{filename}"
    checksum = sha(raw)
    key = sha(f"{source}\0{relative}\0{checksum}".encode())
    ip = None
    outputs = {}
    sections = []
    frame = []

    def add(command, output, status):
        h = sha(output)
        outputs[h] = output
        sections.append(
            {"command": command, "hash": h, "size": len(output), "status": status}
        )

    if site.upper() == "APIC" and filename.endswith(".gz"):
        if not raw.startswith(b"\x1f\x8b"):
            raise ValueError("invalid gzip header")
        kind = "apic"
        name = re.sub(
            r"-ce2_DailyAutoBackup-.*$",
            "",
            filename.removesuffix(".gz").removesuffix(".tar"),
        )
        add("snapshot", raw, "success")
        frame = ["", ""]
    elif filename.lower().endswith(".txt"):
        name = path.stem
        host = re.match(rb"^(?:\xef\xbb\xbf)?host:[ \t]*(\S+)", raw, re.IGNORECASE)
        if host:
            ip = str(ipaddress.ip_address(host[1].decode("ascii")))
        matches = list(HEADER.finditer(raw))
        if not matches:
            if not host or not re.search(rb"(?i)fail|error|unreachable|timed out", raw):
                raise ValueError("unrecognized text layout")
            kind = "failure"
            add("collection failure", raw, "failed")
            frame = ["", ""]
        else:
            if len(matches) > 1000:
                raise ValueError("over 1000 command sections")
            kind = "cli"
            previous = 0
            for i, match in enumerate(matches):
                end = matches[i + 1].start() if i + 1 < len(matches) else len(raw)
                # Separate only the collector's own delimiters. Preserve any other bytes.
                for _ in range(2 if i + 1 < len(matches) else 1):
                    if end <= match.end() or raw[end - 1] != 10:
                        break
                    end -= 2 if raw[end - 2 : end] == b"\r\n" else 1
                frame.append(raw[previous : match.end()].decode("utf-8"))
                output = raw[match.end() : end]
                add(match[1].decode("utf-8").strip(), output, classify(output))
                previous = end
            frame.append(raw[previous:].decode("utf-8"))
    else:
        raise ValueError("unsupported file type")
    if not name or max(len(name), len(site)) > 128:
        raise ValueError("invalid device name or site")
    if any(not s["command"] or len(s["command"]) > 128 for s in sections):
        raise ValueError("invalid command label")
    # The dry run checks the same lossless reconstruction contract as the receiver.
    rebuilt = hashlib.sha256()
    for prefix, section in zip(frame, sections, strict=False):
        rebuilt.update(prefix.encode())
        rebuilt.update(outputs[section["hash"]])
    rebuilt.update(frame[-1].encode())
    if rebuilt.hexdigest() != checksum:
        raise ValueError("reconstruction failed")
    manifest = {
        "path": relative,
        "day": day,
        "site": site,
        "name": name,
        "ip": ip,
        "collected": collected,
        "digest": checksum,
        "kind": kind,
        "sections": sections,
        "frame": frame,
    }
    return key, manifest, outputs


def read_entry(entry, source):
    try:
        return parse(*entry, source)
    except (ValueError, OSError) as error:
        print(f"Cannot parse {entry[0]} ({type(error).__name__})", file=sys.stderr)
        return None


class Client:
    def __init__(self, url, mbps=0):
        import requests

        self.url = url.rstrip("/") + "/api/internal/backups/import/"
        parsed = urlsplit(url)
        if (
            not parsed.hostname
            or parsed.username
            or parsed.query
            or parsed.fragment
            or (
                parsed.scheme != "https"
                and not (
                    parsed.scheme == "http"
                    and parsed.hostname in {"localhost", "127.0.0.1", "::1"}
                )
            )
        ):
            raise ValueError("Set BACKUP_IMPORT_URL to the HTTPS origin of Netroku")
        token = os.environ.get("BACKUP_IMPORT_TOKEN", "")
        if len(token) < 32:
            raise ValueError("Set BACKUP_IMPORT_TOKEN")
        self.rate = mbps * 125000
        self.next_send = 0
        self.session = requests.Session()
        self.session.headers["Authorization"] = "Bearer " + token

    def post(self, action, body):
        import requests

        payload = json.dumps(body, separators=(",", ":")).encode()
        for attempt in range(5):
            if self.rate:
                time.sleep(max(0, self.next_send - time.monotonic()))
                self.next_send = time.monotonic() + len(payload) / self.rate
            try:
                result = self.session.post(
                    self.url + action,
                    data=payload,
                    headers={"Content-Type": "application/json"},
                    allow_redirects=False,
                    timeout=(10, 180),
                )
                if result.status_code == 200:
                    return result.json()
                if result.status_code < 500 and result.status_code != 429:
                    raise Rejected(action, result.status_code)
            except requests.RequestException:
                pass
            if attempt < 4:
                time.sleep(2**attempt)
        raise RuntimeError("Server unavailable. Check connection and resume.")


class Rejected(RuntimeError):
    def __init__(self, action, status):
        self.status = status
        super().__init__(f"Netroku rejected {action} (HTTP {status})")


def send_batch(client, db, job, source, entries, stats, mode):
    keys = [item[0] for _, item in entries]
    if mode == "verify":
        verified = set(client.post("verify", {"keys": keys})["verified"])
        stats["verified"] += len(verified)
        for _, item in entries:
            if item[0] not in verified:
                stats["failed"] += 1
                print("Not verified:", item[1]["path"], file=sys.stderr)
        return
    import zstandard

    all_hashes = {h for _, item in entries for h in item[2]}
    check = client.post(
        "missing",
        {
            "keys": keys,
            "hashes": list(all_hashes),
            "binary": entries[0][1][1]["kind"] == "apic",
        },
    )
    known = set(check["known"])
    files = []
    uploads = {}
    compressor = zstandard.ZstdCompressor(level=3)
    for _, (key, manifest, outputs) in entries:
        if key in check["done"]:
            continue
        files.append(manifest)
        for h, data in outputs.items():
            if h not in known and h not in uploads:
                encoded = (
                    data if manifest["kind"] == "apic" else compressor.compress(data)
                )
                uploads[h] = base64.b64encode(encoded).decode("ascii")
    saved = 0
    if files:
        report = client.post(
            "files", {"job": job, "source": source, "files": files, "uploads": uploads}
        )
        saved = report["imported"]
        stats["stored"] += report["stored"]
        stats["unique"] += report["unique"]
        stats["original"] += sum(s["size"] for f in files for s in f["sections"])
    stats["imported"] += saved
    stats["skipped"] += len(entries) - saved
    with db:
        db.executemany(
            "INSERT OR REPLACE INTO done VALUES(?,?)",
            [(item[1]["path"], signature(st)) for st, item in entries],
        )


def transfer(client, db, job, source, entries, stats, mode):
    try:
        send_batch(client, db, job, source, entries, stats, mode)
    except Rejected as exc:
        if exc.status not in (400, 409, 413, 422):
            raise
        if len(entries) > 1:
            middle = len(entries) // 2
            for chunk in (entries[:middle], entries[middle:]):
                transfer(client, db, job, source, chunk, stats, mode)
        else:
            stats["failed"] += 1
            print(entries[0][1][1]["path"], exc, file=sys.stderr)


def process(
    root, source, day, site, workers, mode, client=None, db=None, exclude_sites=()
):
    job = uuid.uuid4().hex
    total = sum(1 for _ in paths(root, day, site, exclude_sites))
    if not total:
        raise ValueError("No matching files under YYYY-MM-DD_BACKUP-CONFIG/<site>/")
    stats = {
        "total": total,
        "failed": 0,
        "skipped": 0,
        "imported": 0,
        "verified": 0,
        "unique": 0,
        "original": 0,
        "stored": 0,
    }
    counts = Counter()
    started = time.monotonic()
    last = 0
    current = None

    def progress(state):
        nonlocal last
        last = time.monotonic()
        info = {
            **stats,
            "mode": mode,
            "source": source,
            "state": state,
            "elapsed": last - started,
            "day": current.parent.parent.name[:10] if current else None,
            "site": current.parent.name if current else None,
        }
        if client:
            client.post("progress", {"job": job, "progress": info})
        print(json.dumps({**info, **counts}), flush=True)

    progress("running")
    try:
        with ThreadPoolExecutor(workers) as pool:
            for group in batches(paths(root, day, site, exclude_sites)):
                current = group[0][0]
                pending = []
                for path, st in group:
                    relative = path.relative_to(root).as_posix()
                    if (
                        st
                        and mode == "import"
                        and db.execute(
                            "SELECT 1 FROM done WHERE path=? AND signature=?",
                            (relative, signature(st)),
                        ).fetchone()
                    ):
                        stats["skipped"] += 1
                        continue
                    pending.append((path, st))
                entries = []
                for (_, st), item in zip(
                    pending, pool.map(lambda row: read_entry(row, source), pending)
                ):
                    if not item:
                        stats["failed"] += 1
                        continue
                    entries.append((st, item))
                    counts[item[1]["kind"]] += 1
                    counts["date_only"] += int(item[1]["collected"] is None)
                    if item[1]["kind"] == "cli":
                        counts["commands"] += len(item[1]["sections"])
                if entries and client:
                    transfer(client, db, job, source, entries, stats, mode)
                if time.monotonic() - last >= 5:
                    progress("running")
    except (Exception, KeyboardInterrupt):
        if client:
            try:
                progress("interrupted")
            except RuntimeError:
                pass
        raise
    progress("complete")
    return int(stats["failed"] > 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["scan", "import", "resume", "verify"])
    parser.add_argument("root", type=Path, nargs="?")
    parser.add_argument("--date", type=lambda s: date.fromisoformat(s).isoformat())
    parser.add_argument("--site")
    parser.add_argument(
        "--exclude-site",
        action="append",
        default=[],
        metavar="NAME",
        help="Skip this exact, case-sensitive site directory on each selected day. Repeat for multiple sites.",
    )
    parser.add_argument("--workers", default=4, type=int, choices=range(1, 33))
    parser.add_argument("--source", default="linux")
    parser.add_argument(
        "--mbps",
        type=int,
        default=0,
        help="Average upload rate in megabits/sec, 0 for unlimited",
    )
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--state",
        type=Path,
        default=Path.home() / ".local/state/netroku-import/state.sqlite",
    )
    args = parser.parse_args()
    if args.dry_run and args.mode != "import":
        parser.error("--dry-run is only valid with import")
    excluded = set(args.exclude_site)
    if any(not name or "/" in name or name in {".", ".."} for name in excluded):
        parser.error("--exclude-site expects a directory name without a path")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", args.source):
        parser.error("Invalid source name")
    root = args.root.resolve() if args.root else None
    if args.mode in ("scan", "import") and (not root or not root.is_dir()):
        parser.error("Supply the archive root")
    if args.mode == "scan":
        groups = Counter()
        total = 0
        for path in paths(root, args.date, args.site, excluded):
            groups[path.suffix] += 1
            total += path.stat().st_size
        print(
            json.dumps({"files": sum(groups.values()), "bytes": total, "types": groups})
        )
        return int(not groups)
    if args.dry_run:
        return process(
            root,
            args.source,
            args.date,
            args.site,
            args.workers,
            "dry-run",
            exclude_sites=excluded,
        )
    os.umask(0o077)
    endpoint = os.getenv("BACKUP_IMPORT_URL", "").rstrip("/")
    if args.mbps < 0:
        parser.error("--mbps must be nonnegative")
    client = Client(endpoint, args.mbps)
    state = args.state.resolve()
    if root and state.is_relative_to(root):
        parser.error("Keep the SQLite checkpoint outside the archive")
    state.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(str(state) + ".lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        db = sqlite3.connect(state)
        db.executescript("""
            CREATE TABLE IF NOT EXISTS done(path TEXT PRIMARY KEY,signature TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY,options TEXT NOT NULL);
        """)
        saved = db.execute("SELECT options FROM settings WHERE id=1").fetchone()
        previous = json.loads(saved[0]) if saved else {}
        if args.mode == "resume" or not root:
            if not saved:
                parser.error("No import to resume or verify")
            root = Path(previous["root"])
            args.source = previous["source"]
            excluded.update(previous.get("exclude_sites", []))
            if not args.date and not args.site:
                args.date = previous["day"]
                args.site = previous["site"]
        opts = {
            "root": str(root),
            "endpoint": endpoint,
            "source": args.source,
            "day": args.date,
            "site": args.site,
            "exclude_sites": sorted(excluded),
        }
        if previous and any(
            previous[k] != opts[k] for k in ("root", "endpoint", "source")
        ):
            parser.error(
                "Root, server or source changed. Use a different --state file."
            )
        if args.mode != "verify":
            with db:
                db.execute(
                    "INSERT OR REPLACE INTO settings VALUES (1,?)", (json.dumps(opts),)
                )
        return process(
            root,
            args.source,
            args.date,
            args.site,
            args.workers,
            "verify" if args.mode == "verify" else "import",
            client,
            db,
            exclude_sites=excluded,
        )


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, ValueError, OSError, sqlite3.Error) as error:
        sys.exit(str(error))
