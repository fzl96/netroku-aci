import hashlib
import json
import os
from datetime import datetime
from pathlib import Path

import pytest
from import_backups import ZONE, parse, paths, process


def fixture(root: Path, name="switch.txt"):
    path = root / "2026-07-27_BACKUP-CONFIG" / "DCI" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        b"host: 192.0.2.1\r\n\r\n### Command: show run\r\nhostname A\r\n\r\n### Command: show logg\n\xffhello\n\n### Command: show logg\n"
    )
    return path


def test_lossless_with_repeated_blank_and_non_utf8_sections(tmp_path):
    path = fixture(tmp_path)
    stamp = datetime(2026, 7, 27, 0, 30, tzinfo=ZONE).timestamp()
    os.utime(path, (stamp, stamp))
    _, file, outputs = parse(path, path.stat(), "linux")
    assert file["collected"] == "2026-07-26T17:30:00.000Z"
    assert file["ip"] == "192.0.2.1"
    assert [s["command"] for s in file["sections"]] == [
        "show run",
        "show logg",
        "show logg",
    ]
    assert file["sections"][-1]["status"] == "failed"
    assert file["digest"] == hashlib.sha256(path.read_bytes()).hexdigest()
    assert b"\xffhello" in outputs.values()


def test_mtime_fallback_and_incremental_source_keys(tmp_path):
    path = fixture(tmp_path)
    os.utime(path, (1, 1))
    before = path.stat()
    key, file, _ = parse(path, before, "linux")
    assert file["collected"] is None
    assert file["day"] == "2026-07-27"
    assert key == parse(path, before, "linux")[0]
    path.write_bytes(b"host: 192.0.2.1\nError: connection failed\n")
    with pytest.raises(ValueError, match="changed"):
        parse(path, before, "linux")
    changed, record, _ = parse(path, path.stat(), "linux")
    assert changed != key
    assert record["kind"] == "failure"


def test_filters_and_links(tmp_path):
    path = fixture(tmp_path)
    (path.parent / "skip.txt").symlink_to(path)
    (path.parent.parent / "other").symlink_to(path.parent)
    assert list(paths(tmp_path)) == [path]
    assert not list(paths(tmp_path, site="other"))
    assert not list(paths(tmp_path, day="2026-07-28"))


def test_unrecognized_file_not_promoted_to_backup(tmp_path):
    path = fixture(tmp_path)
    path.write_bytes(b"just a note")
    with pytest.raises(ValueError, match="unrecognized"):
        parse(path, path.stat(), "linux")


def test_dry_run_counts_only_cli_commands(tmp_path, capsys):
    path = fixture(tmp_path)
    (path.parent / "offline.txt").write_bytes(b"host: 192.0.2.2\nError: failed\n")
    snapshots = path.parent.parent / "APIC"
    snapshots.mkdir()
    (snapshots / "controller.tar.gz").write_bytes(b"\x1f\x8btest")
    assert process(tmp_path, "linux", None, None, 2, "dry-run") == 0
    result = json.loads(capsys.readouterr().out.splitlines()[-1])
    assert result["commands"] == 3
    assert result["cli"] == result["failure"] == result["apic"] == 1
