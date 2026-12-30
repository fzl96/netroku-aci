"""Typed device lists, shared accounts and the Catalyst Center list. No device is contacted."""

import os

import pytest

import access
import audit
import branches
import collectors
import dnac
import service
import settings

SECRET = "example-secret"
ACCOUNTS = {
    "Primary": {"username": "first", "password": SECRET},
    "Secondary": {"username": "second", "password": SECRET + "-2"},
}
URL = "/work?feature=access"


@pytest.fixture
def client(tmp_path, monkeypatch):
    for module in (settings, service):
        monkeypatch.setattr(module, "DATA", tmp_path / "private")
    monkeypatch.setenv("ENCRYPTION_KEY", os.urandom(32).hex())
    monkeypatch.setattr(service, "directory", dnac.Directory())
    service.initialize()
    c = service.app.test_client()
    c.environ_base["HTTP_AUTHORIZATION"] = "Bearer " + service.key("http").hex()
    return c


def test_pasted_lists():
    text = "192.0.2.1\n192.0.2.2, 192.0.2.3;192.0.2.1\n\nEast Office\t192.0.2.4\r\n"
    found = access.parse_targets(text, "Devices")
    assert [d["ip"] for d in found] == [f"192.0.2.{n}" for n in (1, 2, 3, 4)]
    assert found[3]["name"] == "East Office"
    assert access.parse_targets(access.as_text(found), "Devices") == found
    for bad in ("192.0.2.999", "router-1", "192.0.2.1 192.0.2.2 East", "192.0.2.1 =x"):
        with pytest.raises(access.AccessError):
            access.parse_targets(bad, "Devices")


def test_accounts_are_stored_once_and_never_shown(client):
    assert client.post(URL, json={"action": "save"}).status_code == 400
    form = {"action": "save", "accounts": ACCOUNTS, "hosts": "65-67"}
    form["dnac"] = {"url": "https://center.example/", **ACCOUNTS["Primary"]}
    assert client.post(URL, json=form).status_code == 200
    reply = client.get(URL)
    assert SECRET not in reply.text and reply.json["hosts"] == "65 66 67"
    assert [a["saved"] for a in reply.json["accounts"]] == [True, True, False]
    stored = (settings.DATA / "automation.sqlite").read_bytes()
    assert SECRET.encode() not in stored

    # A blank password keeps the saved one, and only for the same user and server.
    blank = {
        k: {"username": v["username"], "password": ""} for k, v in ACCOUNTS.items()
    }
    same = {"url": "https://center.example", "username": "first", "password": ""}
    keep = {"action": "save", "accounts": blank, "dnac": same}
    assert client.post(URL, json=keep).status_code == 200
    moved = {**keep, "dnac": {**same, "url": "https://other.example"}}
    assert client.post(URL, json=moved).status_code == 400
    renamed = {**keep, "accounts": {"Primary": {"username": "x", "password": ""}}}
    assert client.post(URL, json=renamed).status_code == 400
    plain = {**keep, "dnac": {**same, "url": "http://center.example"}}
    assert client.post(URL, json=plain).status_code == 400


def test_accounts_are_tried_in_order(monkeypatch):
    tried = []

    class Session:
        def enable(self):
            pass

        def find_prompt(self):
            return "RT-EAST#"

    def connect(**params):
        tried.append((params["device_type"], params["username"]))
        if tried[-1] != ("cisco_ios_telnet", "second"):
            raise audit.NetmikoAuthenticationException(SECRET)
        return Session()

    monkeypatch.setattr(audit, "ConnectHandler", connect)
    monkeypatch.setattr(audit, "port_open", lambda ip, port=22: True)
    shared = {"accounts": ACCOUNTS}
    config = {"targets": {"Devices": [{"ip": "192.0.2.1", "name": ""}]}}
    config = access.prepare("branch-audit", config, shared)
    device = config["devices"]["Devices"][0]
    assert audit.connect(device)[1] == "OK"
    assert tried == [
        ("cisco_ios", "first"),
        ("cisco_ios", "second"),
        ("cisco_ios_telnet", "first"),
        ("cisco_ios_telnet", "second"),
    ]
    assert device["hostname"] == "RT-EAST"
    assert audit.access_text(device, "OK") == "OK, Telnet secondary"
    # The next session starts with the method that worked.
    del tried[:]
    assert audit.connect(device)[1] == "OK" and len(tried) == 1

    # A closed port is never offered a password.
    del tried[:], device["login"]
    monkeypatch.setattr(audit, "port_open", lambda ip, port=22: False)
    assert audit.connect(device) == (None, "Unreachable") and not tried
    assert [m["method"] for m in access.logins({**shared, "telnet": False})] == [
        "ssh",
        "ssh",
    ]


def test_controllers_use_their_own_account():
    config = {"targets": {"AireOS": [{"ip": "192.0.2.1", "name": "WLC-1"}]}}
    shared = {"accounts": {**ACCOUNTS, "Wireless": {"username": "w", "password": "p"}}}
    device = access.prepare("wlc-checklist", config, shared)["devices"]["Controllers"][
        0
    ]
    assert device["device_type"] == "cisco_wlc" and device["hostname"] == "WLC-1"
    assert [login["username"] for login in device["logins"]] == ["w"]
    with pytest.raises(access.AccessError, match="account"):
        access.prepare("wlc-checklist", config, {})
    with pytest.raises(access.AccessError, match="address"):
        access.prepare("wlc-checklist", {"targets": {}}, shared)


def test_lists_from_the_csv_version_are_kept():
    row = {"ip": "192.0.2.1", "site": "East", "device_type": "cisco_xe"}
    old = {
        "devices": {"Devices": [{**row, "role": "router"}, {**row, "role": "switch"}]}
    }
    assert access.saved_targets("cutover", old) == {
        "Devices": [{"ip": "192.0.2.1", "name": "East"}]
    }
    old = {"devices": {"Controllers": [{**row, "device_type": "cisco_wlc"}]}}
    assert list(access.saved_targets("wlc-checklist", old)) == ["AireOS"]


def test_run_saves_the_typed_list(client):
    url = "/work?feature=branch-audit"
    client.post(URL, json={"action": "save", "accounts": ACCOUNTS})
    body = {"action": "run", "targets": {"Devices": "192.0.2.1"}, "discover": True}
    assert client.post(url, json=body).status_code == 202
    state = client.get(url).json
    assert state["configured"] and state["accounts"] and state["busy"]
    assert state["settings"]["targets"][0]["text"] == "192.0.2.1"
    assert state["settings"]["discover"] is True


def test_dnac_lists_have_no_switch_search():
    old = {"workers": {}}
    data = {"targets": {"Devices": "192.0.2.1"}, "source": "dnac", "discover": True}
    assert settings.configure("branch-audit", data, old)["discover"] is False


def test_switches_are_added_after_their_router(tmp_path, monkeypatch):
    found = {"192.0.2.65": {"192.0.2.66": ("SW", "CDP"), "192.0.2.67": ("", "ARP")}}

    class Connection:
        def __init__(self, ip):
            self.ip = ip

        def disconnect(self):
            pass

    monkeypatch.setattr(audit, "connect", lambda d: (Connection(d["ip"]), "OK"))
    monkeypatch.setattr(
        branches, "switches_behind", lambda s, d, hosts: found.get(d["ip"], {})
    )
    devices = [{"ip": "192.0.2.65"}, {"ip": "192.0.2.67"}]
    config = {"devices": {"Devices": devices}, "options": {}, "workers": {"Devices": 1}}
    result = branches.with_switches(config, collectors.map_devices)["Devices"]
    assert [d["ip"] for d in result] == ["192.0.2.65", "192.0.2.66", "192.0.2.67"]


def test_site_names():
    assert branches.site_name("RT_KC_EAST_1") == "KC EAST"
    assert branches.site_name("RT-EAST") == "EAST"
    assert branches.site_name("CORE") == "CORE"


class Reply:
    def __init__(self, body, status=200):
        self.body, self.status_code, self.headers = body, status, {}

    def json(self):
        return self.body


def test_catalyst_center_list(client, monkeypatch):
    calls = []
    devices = [
        dict(id="a", managementIpAddress="192.0.2.1", hostname="RT", family="Routers"),
        dict(id="b", managementIpAddress="192.0.2.2", family="Unified AP"),
        dict(id="c", managementIpAddress="192.0.2.3", family="Wireless Controller"),
    ]
    replies = {
        "network-device?": {"response": devices},
        "/site": {"response": [{"id": "s", "siteNameHierarchy": "Global/East/HQ"}]},
        "/membership/s": {"device": [{"response": [{"instanceUuid": "a"}]}]},
    }

    def request(self, method, url, **options):
        calls.append((method, url))
        assert options["allow_redirects"] is False
        if "auth/token" in url:
            ok = options["auth"][1] == SECRET
            return Reply({"Token": "t"}) if ok else Reply({}, 401)
        return Reply(next(v for k, v in replies.items() if k in url))

    monkeypatch.setattr(dnac, "PAUSE", 0)
    monkeypatch.setattr(dnac.requests.Session, "request", request)
    login = {"url": "https://center.example", **ACCOUNTS["Primary"]}
    service.directory.fetch(login)
    listed = client.get(URL).json["directory"]
    assert [d["ip"] for d in listed["devices"]] == ["192.0.2.1"]
    assert listed["devices"][0]["site"] == "East/HQ" and not listed["error"]
    assert [m for m, _ in calls].count("POST") == 1

    del calls[:]
    service.directory.fetch({**login, "password": "wrong"})
    listed = client.get(URL).json["directory"]
    assert "rejected" in listed["error"] and len(calls) == 1
    assert client.post(URL, json={"action": "fetch"}).status_code == 400
