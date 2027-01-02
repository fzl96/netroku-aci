import json
from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock

import pytest
import requests
from backup_worker import PART, Queue, collect, digest, due

DEVICE = {
    "id": "device",
    "name": "s1",
    "site": "lab",
    "ip": "192.0.2.42",
    "platform": "iosxe",
    "credentials": {"username": "test", "password": "secret-for-testing"},
}
PLAN = {
    "id": "schedule",
    "profile": "p",
    "manual": "run",
    "zone": "Asia/Jakarta",
    "minute": 420,
    "hours": 6,
    "enabled": False,
    "devices": [DEVICE],
    "commands": ["show run", "show inv", "show run"],
    "retries": 0,
    "timeout": 30,
    "concurrency": 2,
}
NOW = datetime(2027, 1, 1, tzinfo=UTC)


def test_cli_preserves_sections_and_unsupported_commands():
    connect = MagicMock()
    outputs = ["hostname test\r\nend", "% Invalid input", "hostname test\r\nend"]
    connect.return_value.__enter__.return_value.send_command.side_effect = outputs
    payload = json.loads(collect(DEVICE, PLAN, connect))
    assert [r["status"] for r in payload["results"]] == [
        "success",
        "unsupported",
        "success",
    ]
    original = "host: 192.0.2.42\n\n### Command: show run\nhostname test\r\nend\n\n### Command: show inv\n% Invalid input\n\n### Command: show run\nhostname test\r\nend\n"
    assert payload["digest"] == digest(original.encode())
    connect.side_effect = OSError("fake failure")
    assert json.loads(collect(DEVICE, PLAN, connect))["unreachable"]


def test_inventory_schedules_require_fresh_approval(tmp_path):
    q = Queue(tmp_path, bytes(32))
    managed = dict(PLAN, id="inventory-policy")
    assert q.update_schedules([PLAN, managed]) == [PLAN, managed]
    assert q.cache() == [PLAN]
    assert q.update_schedules([]) == []
    assert q.cache() == []


def test_manual_and_scheduled_occurrences():
    assert list(due(PLAN, NOW)) == ["run"]
    plan = dict(PLAN, manual=None, enabled=True)
    assert len(list(due(plan, NOW))) == 1
    assert list(due(plan, NOW)) == list(due(plan, NOW + timedelta(seconds=59)))
    assert not list(due(plan, NOW + timedelta(minutes=1)))


def test_queue_restarts_and_replays(tmp_path):
    key = b"x" * 32
    q = Queue(tmp_path, key)
    q.cache([PLAN])
    q.enqueue(q.cache(), NOW)
    q.enqueue(q.cache(), NOW)
    assert q.health()["pending"] == 1
    q.capture(lambda *_: b"private-output" + b"x" * PART)
    q.db.close()
    data = (tmp_path / "queue.sqlite").read_bytes()
    assert b"secret-for-testing" not in data and b"private-output" not in data
    q = Queue(tmp_path, key)
    with pytest.raises(requests.ConnectionError):
        q.deliver(MagicMock(side_effect=requests.ConnectionError()))
    assert q.health()["pending"] == 1
    send = MagicMock()
    q.deliver(send)
    assert send.call_count == 5
    assert b"credentials" not in send.call_args_list[0].args[2]
    assert q.health()["pending"] == 0
    q.enqueue([PLAN], NOW)
    assert q.health()["pending"] == 0


def test_pause_and_quarantine(tmp_path, monkeypatch):
    q = Queue(tmp_path, b"x" * 32)
    q.enqueue([PLAN], NOW)
    monkeypatch.setenv("BACKUP_MIN_FREE_MB", "100000000")
    collector = MagicMock(return_value=b"capture")
    q.capture(collector)
    collector.assert_not_called()
    monkeypatch.setenv("BACKUP_MIN_FREE_MB", "0")
    q.capture(collector)
    response = requests.Response()
    response.status_code = 409
    q.deliver(MagicMock(side_effect=requests.HTTPError(response=response)))
    assert q.health()["blocked"] == 1
    assert q.db.execute("select count(*) from outputs").fetchone()[0] == 1


def test_slow_collection_does_not_skip_the_next_slot(tmp_path):
    q = Queue(tmp_path, b"x" * 32)
    scheduled = dict(PLAN, manual=None, enabled=True)
    q.enqueue([scheduled], NOW + timedelta(minutes=15), NOW - timedelta(minutes=5))
    q.enqueue([scheduled], NOW + timedelta(minutes=16), NOW - timedelta(minutes=5))
    assert q.health()["pending"] == 1


def test_pause_after_one_device_can_drain_and_resume(tmp_path):
    q = Queue(tmp_path, b"x" * 32)
    q.enqueue(
        [dict(PLAN, devices=[DEVICE, dict(DEVICE, id="other")], concurrency=1)], NOW
    )
    old = q.health
    q.health = MagicMock(side_effect=[{"free": 10**12}, {"free": 0}])
    q.capture(lambda *_: b"first")
    send = MagicMock()
    q.deliver(send)
    assert send.call_count == 3
    q.health = old
    assert q.health()["pending"] == 1
    collector = MagicMock(return_value=b"second")
    q.capture(collector)
    collector.assert_called_once()
    q.deliver(send)
    assert q.health()["pending"] == 0
