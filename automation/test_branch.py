"""Branch generation exercises a private worker DB and synthetic templates."""

from pathlib import Path
import uuid

import pytest

import settings
from test_service import client, isolate

URL = "/work?feature=branch-template"


def sample():
    return dict(
        action="save",
        name="Branch router",
        text="hostname <<HOSTNAME>>\r\n<< IP-LAN >>.1 <<IP-LAN>>.2\r\n<<site>> <<mgmt>>\r\n",
        fields=[
            dict(key="HOSTNAME", label="Device name"),
            dict(key="IP-LAN", label="LAN prefix"),
            dict(key="site", label="Site", source="branch"),
            dict(key="mgmt", label="Loopback", source="ip"),
        ],
    )


def generation(client):
    response = client.post(URL, json=sample())
    assert response.status_code == 200
    return dict(
        action="generate",
        id=response.json["id"],
        revision=1,
        requestId=uuid.uuid4().hex,
        branch="HQ / South",
        ip="192.0.2.91",
        values={"HOSTNAME": "test-1", "IP-LAN": "192.0.2"},
    )


def test_branch_files_and_history(client):
    body = generation(client)
    body.update(engineer="Alice", requester="Bob")
    response = client.post(URL, json=body, headers={"X-Actor-Name": "operator%201"})
    assert response.status_code == 201
    row = response.json
    assert row["account"] == "operator 1" and row["created"] > 0
    assert row["filename"].endswith(".txt")
    assert client.post(URL, json=body).json == row
    assert client.get(URL + "&search=alice&filter=" + body["id"]).json["history"] == [
        row
    ]
    assert not client.get(URL + "&search=unknown").json["history"]
    assert "test-1" not in client.get(URL).text
    expected = "hostname test-1\r\n192.0.2.1 192.0.2.2\r\nHQ / South 192.0.2.91\r\n"
    path = settings.DATA / "results" / "branch-template" / row["filename"]
    assert path.read_bytes() == expected.encode()
    url = URL + "&file=" + row["id"]
    assert client.get(url).json["text"] == expected
    changed = {**sample(), "id": body["id"], "revision": 1, "name": "New name"}
    assert client.post(URL, json=changed).status_code == 200
    assert client.post(URL, json=changed).status_code == 409
    body["requestId"] = uuid.uuid4().hex
    assert client.post(URL, json=body).status_code == 409
    download = client.get(url + "&download=1")
    assert download.data == expected.encode()
    assert "attachment" in download.headers["Content-Disposition"]
    download.close()
    assert client.get(url).json["record"]["template"] == "Branch router"
    assert b"hostname <<" not in (settings.DATA / "automation.sqlite").read_bytes()


def test_custom_parameter_and_repeated_name(client):
    custom = dict(
        action="save",
        name="Switch",
        text="<<rack / cabinet>> <<rack / cabinet>>",
        fields=[dict(key="rack / cabinet", label="Installation rack")],
    )
    identifier = client.post(URL, json=custom).json["id"]
    item = client.get(URL + "&template=" + identifier).json
    assert item["fields"][0]["label"] == "Installation rack"
    body = dict(
        action="generate",
        requestId=uuid.uuid4().hex,
        id=identifier,
        revision=1,
        branch="HQ",
        ip="2001:db8::1",
        values={"rack / cabinet": r"A\1"},
    )
    row = client.post(URL, json=body).json
    assert row["engineer"] == row["requester"] == ""
    assert client.get(URL + "&file=" + row["id"]).json["text"] == r"A\1 A\1"


@pytest.mark.parametrize("text", ["<<>>", "<<  >>", "<<open", "bad>>", "<<different>>"])
def test_reject_invalid_template(client, text):
    assert (
        client.post(URL, json={**sample(), "text": text, "fields": []}).status_code
        == 400
    )


def test_required_inputs(client):
    body = generation(client)
    for change in (
        dict(branch=" "),
        dict(ip="bad"),
        dict(values={"HOSTNAME": "R1"}),
        dict(values={"HOSTNAME": "R1", "IP-LAN": "192.0.2.1"}),
        dict(values={"HOSTNAME": "\n", "IP-LAN": "192.0.2"}),
    ):
        assert client.post(URL, json={**body, **change}).status_code == 400
    assert not client.get(URL).json["history"]


def test_delete_template_then_one_export(client):
    body = generation(client)
    first = client.post(URL, json=body).json
    second = client.post(URL, json={**body, "requestId": uuid.uuid4().hex}).json
    delete = dict(action="delete-template", id=body["id"], revision=2)
    assert client.post(URL, json=delete).status_code == 409
    assert client.post(URL, json={**delete, "revision": 1}).status_code == 200
    state = client.get(URL).json
    assert not state["templates"] and len(state["history"]) == 2
    url = URL + "&file=" + first["id"]
    assert client.get(url).status_code == 200
    remove = dict(action="delete-file", id=first["id"], filename=first["filename"])
    assert (
        client.post(URL, json={**remove, "filename": second["filename"]}).status_code
        == 409
    )
    assert client.post(URL, json=remove).status_code == 200
    assert client.get(url + "&download=1").status_code == 400
    assert client.get(URL).json["history"] == [second]
    folder = settings.DATA / "results" / "branch-template"
    assert not (folder / first["filename"]).exists()
    assert (folder / second["filename"]).is_file()


def test_locked_file_keeps_history(client, monkeypatch):
    record = client.post(URL, json=generation(client)).json

    def locked(*args, **kwargs):
        raise PermissionError

    monkeypatch.setattr(Path, "unlink", locked)
    delete = dict(action="delete-file", id=record["id"], filename=record["filename"])
    assert client.post(URL, json=delete).status_code == 400
    assert client.get(URL).json["history"] == [record]
    assert client.get(URL + "&file=" + record["id"]).status_code == 200
