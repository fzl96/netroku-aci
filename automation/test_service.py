"""Offline service and collection tests. No operator inventory or network required."""

from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
import os
import time

import pytest

import collectors as jobs
import service
import settings

SWITCH = "switch-1;192.0.2.1;cisco_ios;operator;example-only"
APIC = "controller;192.0.2.2;Cisco_APIC;operator;example-only"
MIXED = f"{settings.HEALTH}\n{SWITCH}\n{APIC}"
ACI_URL = "/work?feature=health-aci"
LEGACY_URL = "/work?feature=health-legacy"
BACKUP = "JKT;switch-1;;cisco_ios;192.0.2.1;operator;example-only"
URL = "/work?feature=backup"


@pytest.fixture(autouse=True)
def isolate(tmp_path, monkeypatch):
    for module in (settings, service):
        monkeypatch.setattr(module, "DATA", tmp_path / "private")
    monkeypatch.setenv("ENCRYPTION_KEY", os.urandom(32).hex())
    monkeypatch.setenv("AUTOMATION_BACKUP_ROOTS", str(tmp_path / "external"))
    (tmp_path / "external").mkdir()
    for group in ("BACKUP", "HEALTH"):
        monkeypatch.delenv(group + "_WEBEX_TOKEN", raising=False)
        monkeypatch.delenv(group + "_WEBEX_ROOM_ID", raising=False)
    monkeypatch.setattr(
        jobs.requests.sessions.Session,
        "request",
        lambda *args, **kwargs: pytest.fail("Unexpected HTTP"),
    )
    service.initialize()


@pytest.fixture
def client():
    c = service.app.test_client()
    assert c.get(URL).status_code == 401
    c.environ_base["HTTP_AUTHORIZATION"] = "Bearer " + service.key("http").hex()
    return c


def form(**kwargs):
    return {"action": "save", "workers": {"DC": 2}, "uploads": {"DC": BACKUP}, **kwargs}


def test_settings_privacy_validation_and_rotation(client):
    assert not client.get(URL).json["settings"]["ready"]
    assert (
        client.post(
            URL, json=form(webex="custom", token="test-token", room="test-room")
        ).status_code
        == 200
    )
    state = client.get(URL)
    assert state.json["settings"]["ready"]
    for value in (b"example-only", b"test-token", b"test-room"):
        assert (
            value not in state.data
            and value not in (settings.DATA / "automation.sqlite").read_bytes()
        )
    for bad in [
        dict(uploads={"DC": "bad;example-only"}),
        dict(workers={"DC": 101}),
        dict(folder="../other"),
        dict(root="/"),
        dict(uploads={"DC": BACKUP.replace("JKT", "..")}),
    ]:
        response = client.post(URL, json=form(**bad))
        assert response.status_code == 400
        assert b"example-only" not in response.data
    assert client.post(URL, json=form(uploads={}, webex="off")).status_code == 200
    state = client.get(URL).json["settings"]
    assert not state["ready"] and state["counts"] == {"DC": 1}


def test_csv_compatibility():
    row = settings.inventory(
        "health-legacy", "Devices", "\ufeff" + settings.HEALTH + "\n" + SWITCH
    )[0]
    assert row["hostname"] == "switch-1"
    assert (
        settings.inventory("health-legacy", "Devices", SWITCH.replace(";", ","))[0]
        == row
    )
    assert (
        settings.inventory("backup", "HO", BACKUP.replace("JKT", "HO/JKT"))[0]["site"]
        == "HO_JKT"
    )
    with pytest.raises(settings.Invalid):
        settings.inventory("health-aci", "APIC", "sw;192.0.2.1;cisco_ios;test;p")
    with pytest.raises(settings.Invalid):
        settings.inventory("health-legacy", "Devices", SWITCH + "\n" + SWITCH)


@pytest.mark.parametrize(
    ("cadence", "expected"),
    [
        ("hourly", "2026-12-16 15:30"),
        ("daily", "2026-12-17 08:30"),
        ("weekly", "2026-12-21 08:30"),
        ("interval", "2026-12-16 14:50"),
    ],
)
def test_schedule(cadence, expected):
    zone = ZoneInfo(settings.ZONE)
    now = datetime(2026, 12, 16, 14, 40, tzinfo=zone).timestamp()
    due = settings.next_due(
        dict(cadence=cadence, time="08:30", weekday=0, minutes=10), now
    )
    assert datetime.fromtimestamp(due, zone).strftime("%Y-%m-%d %H:%M") == expected


def test_tick_and_restart(client):
    client.post(URL, json=form(cadence="interval", minutes=10))
    due = client.get(URL).json["due"]
    assert service.tick(due - 1) is None
    assert service.tick(due)
    assert service.tick(due + 1) is None
    assert client.post(URL, json={"action": "run"}).status_code == 409
    assert client.post(URL, json=form()).status_code == 409
    service.initialize()
    state = client.get(URL).json
    assert state["selected"]["status"] == "failed" and not state["busy"]


def test_backup_worker_history_and_diff(client, monkeypatch):
    class Device:
        config = "hostname sw1"

        def send_command(self, cmd, **kwargs):
            return self.config if cmd == "show run" else "ok"

        def disconnect(self):
            pass

    monkeypatch.setattr(
        jobs.legacy,
        "connect_to_device",
        lambda d: None if d["hostname"] == "offline" else Device(),
    )
    assert (
        client.post(
            URL,
            json=form(
                root=settings.roots()[1],
                folder="archive",
                uploads={
                    "DC": BACKUP,
                    "HO": BACKUP,
                    "Branch": BACKUP.replace("switch-1", "offline"),
                },
            ),
        ).status_code
        == 200
    )

    def run():
        job = client.post(URL, json={"action": "run"}).json["id"]
        assert service.tick(time.time()) == job
        service.run_job(job)
        return client.get(URL).json["selected"]

    first = run()
    assert first["status"] == "partial"
    assert first["webex"] == "Not forwarded"
    assert Path(first["folder"]).is_relative_to(settings.roots()[1])
    assert "failed-hosts.xlsx" in first["files"]
    assert "HO/JKT/switch-1.txt" in first["files"]
    file = first["files"].index("DC/JKT/switch-1.txt")
    device_url = URL + f"&id={first['id']}&file={file}"
    assert b"hostname sw1" in client.get(device_url).data
    assert client.get(device_url.replace("backup", "health-aci")).status_code == 400
    assert client.get(device_url.replace("file=", "file=../")).status_code == 400
    Device.config = "hostname sw2"
    client.post(URL, json=form(root=settings.roots()[0], uploads={"Branch": None}))
    second = run()
    assert second["status"] == "success" and first["folder"] != second["folder"]
    diff = client.get(
        URL + f"&id={second['id']}&file={file}&against={first['id']}&other={file}"
    ).json["diff"]
    assert "-hostname sw1" in diff and "+hostname sw2" in diff


def test_backup_names_and_nodes(client, monkeypatch, tmp_path):
    second = BACKUP.replace("192.0.2.1", "192.0.2.2")
    inventory = "\n".join([BACKUP, second, BACKUP])
    config = settings.configure("backup", form(uploads={"DC": inventory}), {})

    def collect(device, path, commands):
        path.write_text("sample")
        return True

    monkeypatch.setattr(jobs, "collect_config", collect)
    result = jobs.execute("backup", config, tmp_path / "out")
    assert result["groups"]["DC"] == {"success": 2, "failed": 0}
    for node in result["nodes"]["DC"]:
        assert node["success"]
        assert "DC/JKT/switch-1@" + node["ip"] + ".txt" in result["files"]
    assert "example-only" not in str(result)
    with pytest.raises(settings.Invalid, match="conflicts with line 1"):
        settings.inventory(
            "backup", "DC", BACKUP + "\n" + BACKUP.replace("operator", "other")
        )


@pytest.mark.parametrize("feature", ["backup", "health-aci", "health-legacy"])
def test_history_by_month(client, feature):
    url = "/work?feature=" + feature
    zone = ZoneInfo(settings.ZONE)
    with service.database(True) as db:
        for i, day in enumerate([1, 7, 8, 15, 22, 29, 30, 31] + [31] * 60 + [1]):
            created = datetime(
                2026 if i < 68 else 2027, 12 if i < 68 else 1, day, tzinfo=zone
            )
            db.execute(
                "INSERT INTO runs(id,feature,created,actor,status,folder) VALUES(?, ?, ?, 'test', 'failed', 'path')",
                (str(i), feature, created.timestamp()),
            )
    latest = client.get(url + "&month=latest").json
    assert latest["months"] == ["2027-01", "2026-12"]
    assert len(latest["history"]) == 1
    previous = client.get(url + "&month=2026-12").json
    assert len(previous["history"]) == 68
    assert [r["week"] for r in previous["history"][-5:]] == [4, 3, 2, 1, 1]
    assert client.get(url).json["more"]


def test_health_snapshots_and_separate_webex(monkeypatch, tmp_path):
    config = settings.configure(
        "health-legacy",
        form(uploads={"Devices": "sw;192.0.2.2;cisco_ios;user;pass"}),
        {},
    )
    monkeypatch.setattr(
        jobs.snapshot,
        "capture_device_output",
        lambda d: {"health_check": {"cpu_utilization": "99%"}},
    )
    monkeypatch.setenv("BACKUP_WEBEX_TOKEN", "token")
    monkeypatch.setenv("BACKUP_WEBEX_ROOM_ID", "room")
    before = tmp_path / "one"
    jobs.execute("health-legacy", config, before)
    result = jobs.execute("health-legacy", config, tmp_path / "two", before)
    assert result["metrics"]["high cpu"] == 1
    assert "comparison.xlsx" in result["files"]
    assert result["webex"] == "Not forwarded"


def test_aci_snapshots(monkeypatch, tmp_path):
    config = settings.configure(
        "health-aci", form(uploads={"APIC": "dc;192.0.2.2;apic;user;pass"}), {}
    )
    api = jobs.aci_snapshot.aci_client
    monkeypatch.setattr(api, "login", lambda *args: ({}, None))
    for name in dir(api):
        if name.startswith("get_"):
            monkeypatch.setattr(api, name, lambda *args: [])
    monkeypatch.setattr(api, "get_fabric_health", lambda *args: 98)
    monkeypatch.setattr(
        api,
        "get_apic_health",
        lambda *args: {
            "imdata": [{"infraWiNode": {"attributes": {"nodeName": "apic"}}}]
        },
    )
    before = tmp_path / "one"
    jobs.execute("health-aci", config, before)
    result = jobs.execute("health-aci", config, tmp_path / "two", before)
    assert result["status"] == "success"
    assert result["metrics"]["sites checked"] == 1
    assert "comparison.xlsx" in result["files"]

    def bad_snapshot(*args):
        raise RuntimeError("sensitive response")

    monkeypatch.setattr(jobs.aci_snapshot, "take_aci_snapshot", bad_snapshot)
    partial = jobs.execute("health-aci", config, tmp_path / "three", before)
    assert partial["status"] == "partial"
    assert partial["groups"]["APIC"]["success"] == 1
    assert partial["metrics"]["snapshots saved"] == 0
    assert "sensitive" not in str(partial)
    assert "comparison.xlsx" not in partial["files"]


def test_health_worker_limits(client):
    counts = {"APIC": 2, "Devices": 15}
    assert (
        client.post(
            ACI_URL,
            json=form(action="setup-health", uploads={"APIC": MIXED}, workers=counts),
        ).status_code
        == 200
    )
    assert client.get(LEGACY_URL).json["healthWorkers"] == counts
    updated = {"APIC": 3, "Devices": 21}
    assert (
        client.post(LEGACY_URL, json=form(uploads={}, workers=updated)).status_code
        == 200
    )
    assert client.get(ACI_URL).json["healthWorkers"] == updated
    assert (
        client.post(
            ACI_URL, json=form(uploads={}, workers={"APIC": 4, "Devices": 101})
        ).status_code
        == 400
    )
    assert client.get(LEGACY_URL).json["healthWorkers"] == updated


def test_apic_paths_use_supported_class(monkeypatch):
    api = jobs.aci_snapshot.aci_client

    class Response:
        def raise_for_status(self):
            pass

        def json(self):
            return {"imdata": [{}]}

    def get(url, **kwargs):
        assert url.endswith("/api/node/class/fabricPathEp.json")
        return Response()

    monkeypatch.setattr(api.requests, "get", get)
    assert api.get_output_path_ep({}, "example.invalid") == [{}]


def test_webex_no_configs(monkeypatch, tmp_path):
    calls = []

    class Success:
        def raise_for_status(self):
            pass

    def send(url, **kwargs):
        calls.append(kwargs)
        return Success()

    monkeypatch.setattr(jobs.requests, "post", send)
    (tmp_path / "backup.zip").touch()
    (tmp_path / "failed-hosts.xlsx").touch()
    assert (
        jobs.notify(
            "backup",
            dict(webex="custom", token="bot", room="room"),
            tmp_path,
            dict(groups={}, metrics={}),
        )
        == "Sent"
    )
    assert len(calls) == 2
    assert calls[1]["files"]["files"][0] == "failed-hosts.xlsx"


def test_missing_volume_cannot_fall_back_to_local_directory(
    client, monkeypatch, tmp_path
):
    monkeypatch.setenv("AUTOMATION_BACKUP_ROOTS", str(tmp_path / "missing"))
    response = client.post(URL, json=form(root=settings.roots()[1]))
    assert response.status_code == 400 and not (tmp_path / "missing").exists()


def test_schedule_records_unmounted_volume(client, monkeypatch):
    client.post(URL, json=form(root=settings.roots()[1], cadence="daily"))
    due = client.get(URL).json["due"]
    monkeypatch.delenv("AUTOMATION_BACKUP_ROOTS")
    assert service.tick(due) is None
    state = client.get(URL).json
    assert state["selected"]["status"] == "failed" and state["due"] > due
    assert "volume" in state["selected"]["error"]


def test_interval_passed_during_collection_is_skipped(client, monkeypatch):
    client.post(URL, json=form(cadence="interval", minutes=5))
    due = client.get(URL).json["due"]
    job = service.tick(due)
    monkeypatch.setattr(service.time, "time", lambda: due + 360)
    service.finish(job, {"status": "success"})
    assert service.tick(due + 361) is None
    assert client.get(URL).json["due"] > due + 361


@pytest.mark.parametrize("feature", ["endpoints", "interfaces"])
def test_retired_inventories_do_not_run_or_lose_saved_data(client, feature):
    url = "/work?feature=" + feature
    with service.database(True) as db:
        db.execute("INSERT INTO profiles VALUES(?,?,?)", (feature, b"archived", 1))
        db.execute(
            "INSERT INTO runs(id,feature,created,actor,status,folder) VALUES('old',?,1,'test','queued','folder')",
            (feature,),
        )
    service.initialize()
    assert service.tick(time.time()) is None
    assert client.get(url).status_code == 400
    assert client.post(url, json={"action": "run"}).status_code == 400
    with service.database() as db:
        assert tuple(db.execute("SELECT config,due FROM profiles").fetchone()) == (
            b"archived",
            None,
        )
        assert db.execute("SELECT status FROM runs").fetchone()[0] == "failed"


@pytest.mark.parametrize(("url", "group"), [(ACI_URL, "APIC"), (LEGACY_URL, "Devices")])
def test_shared_health_csv_and_separate_runs(client, url, group):
    assert client.post(url, json=form(uploads={group: MIXED})).status_code == 200
    for page in (ACI_URL, LEGACY_URL):
        response = client.get(page)
        assert response.json["healthCounts"] == {"health-aci": 1, "health-legacy": 1}
        assert response.json["configured"] and response.json["due"] is None
        assert b"example-only" not in response.data
    with service.database() as db:
        for row in db.execute("SELECT feature,config FROM profiles"):
            config = service.decode(row["feature"], row["config"])
            expected = "cisco_apic" if row["feature"] == "health-aci" else "cisco_ios"
            assert [
                d["device_type"]
                for d in config["devices"][settings.HEALTH_GROUPS[row["feature"]]]
            ] == [expected]
    response = client.post(ACI_URL, json={"action": "run-both"})
    assert response.status_code == 202
    a = client.get(ACI_URL + "&month=latest").json["selected"]
    b = client.get(LEGACY_URL + "&month=latest").json["selected"]
    assert a["id"] == response.json["id"] != b["id"] == response.json["otherId"]
    assert a["folder"] != b["folder"]


def test_shared_health_update_retains_settings_and_rolls_back(client):
    assert (
        client.post(
            LEGACY_URL,
            json=form(
                uploads={"Devices": SWITCH},
                workers={"Devices": 6},
                cadence="daily",
                webex="custom",
                token="test",
                room="test",
            ),
        ).status_code
        == 200
    )
    initial = client.get(LEGACY_URL).json
    assert client.post(LEGACY_URL, json={"action": "run-both"}).status_code == 400
    more = MIXED + "\n" + SWITCH.replace("switch-1", "switch-2").replace(".1;", ".3;")
    assert (
        client.post(
            ACI_URL, json=form(uploads={"APIC": more}, workers={"APIC": 0})
        ).status_code
        == 400
    )
    assert not client.get(ACI_URL).json["configured"]
    assert client.get(LEGACY_URL).json["settings"] == initial["settings"]
    assert client.post(ACI_URL, json=form(uploads={"APIC": more})).status_code == 200
    after = client.get(LEGACY_URL).json
    assert after["due"] == initial["due"]
    assert after["settings"] == {**initial["settings"], "counts": {"Devices": 2}}
    assert client.post(LEGACY_URL, json={"action": "run"}).status_code == 202
    assert client.post(ACI_URL, json=form(uploads={"APIC": MIXED})).status_code == 409
    assert client.post(ACI_URL, json={"action": "run-both"}).status_code == 409
    assert client.post(ACI_URL, json=form(uploads={"APIC": APIC})).status_code == 200
    assert client.get(ACI_URL).json["healthCounts"]["health-legacy"] == 2
    assert not client.get(ACI_URL).json["busy"]


def test_shared_health_validation(client):
    for csv in [SWITCH, MIXED + "\n" + APIC, MIXED + "\ninvalid"]:
        response = client.post(ACI_URL, json=form(uploads={"APIC": csv}))
        assert response.status_code == 400 and b"example-only" not in response.data
        assert not client.get(LEGACY_URL).json["configured"]
    # ACI and Legacy use different workbooks, so their sheet names can overlap.
    same_name = MIXED.replace("controller", "switch-1").replace(";", ",")
    assert (
        client.post(LEGACY_URL, json=form(uploads={"Devices": same_name})).status_code
        == 200
    )


def test_run_both_dispatch_and_download(client, monkeypatch):
    def fake_health(feature, config, out, result, previous):
        group = settings.HEALTH_GROUPS[feature]
        devices = config["devices"][group]
        assert len(devices) == 1
        device = devices[0]
        jobs.record(result, group, device, True)
        (out / (feature + ".txt")).write_text(device["hostname"])

    monkeypatch.setattr(jobs, "health", fake_health)
    assert (
        client.post(LEGACY_URL, json=form(uploads={"Devices": MIXED})).status_code
        == 200
    )
    assert client.post(LEGACY_URL, json={"action": "run-both"}).status_code == 202
    for _ in range(2):
        service.run_job(service.tick(time.time()))
    for url, name, other in [
        (LEGACY_URL, b"switch-1", ACI_URL),
        (ACI_URL, b"controller", LEGACY_URL),
    ]:
        state = client.get(url + "&month=latest").json
        assert len(state["history"]) == 1 and state["selected"]["status"] == "success"
        params = "&id=" + state["selected"]["id"] + "&file=0"
        assert client.get(url + params).data == name
        assert client.get(other + params).status_code == 400


@pytest.mark.parametrize(
    ("url", "group", "csv", "selected", "counts"),
    [
        (ACI_URL, "APIC", MIXED, "aci", (1, 1)),
        (LEGACY_URL, "Devices", MIXED, "legacy", (1, 1)),
        (ACI_URL, "APIC", SWITCH, "legacy", (0, 1)),
        (LEGACY_URL, "Devices", APIC, "aci", (1, 0)),
    ],
)
def test_first_health_setup(client, url, group, csv, selected, counts):
    body = form(
        action="setup-health",
        uploads={group: csv},
        workers={group: 7},
        cadence="daily",
        webex="off",
    )
    response = client.post(url, json=body)
    assert response.status_code == 200
    assert response.json["platform"] == selected
    for endpoint, name, count in [
        (ACI_URL, "APIC", counts[0]),
        (LEGACY_URL, "Devices", counts[1]),
    ]:
        state = client.get(endpoint).json
        assert state["configured"] == bool(count)
        assert state["healthCounts"] == {
            "health-aci": counts[0],
            "health-legacy": counts[1],
        }
        if count:
            assert state["settings"]["workers"][name] == 7
            assert state["settings"]["webex"] == "off"
            assert state["settings"]["cadence"] == "daily"
            assert state["due"] and not state["history"]
    assert client.post(url, json={**body, "cadence": "manual"}).status_code == 409
    assert (
        client.get("/work?feature=health-" + selected).json["settings"]["cadence"]
        == "daily"
    )


def test_initial_health_validation(client):
    for uploads in [{}, {"APIC": MIXED + "\ninvalid"}]:
        response = client.post(
            ACI_URL, json=form(action="setup-health", uploads=uploads)
        )
        assert response.status_code == 400
        assert not client.get(ACI_URL).json["configured"]
        assert not client.get(LEGACY_URL).json["configured"]
