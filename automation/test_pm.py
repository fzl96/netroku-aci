"""Offline PM workflow with synthetic inventory, media and device responses."""

from io import BytesIO
import subprocess
import sys
import time
from zipfile import ZipFile

import imageio_ffmpeg
from docx import Document
from PIL import Image
import pytest
import service
import settings
from pm import capture
from pm.inventory import devices, match_credentials
from test_service import client, isolate

URL = "/work?feature=pm"
CSV = "No,Hostname,IP,Location\n1,SW1,192.0.2.1,R&D\n2,SW1,192.0.2.2,HQ"
LOGIN = "DC,sw1,ssh,cisco_xe,192.0.2.1,operator,sample-secret,ping 192.0.2.10,-,-"


def create(client):
    response = client.post(
        URL, json={"action": "create", "name": "A & B", "inventory": CSV}
    )
    assert response.status_code == 201
    return URL + "&project=" + response.json["id"]


def upload(client, url):
    image = BytesIO()
    Image.new("RGB", (100, 60), "blue").save(image, "JPEG")
    photo = url + "&device=0001-SW1&photo=front&ext=jpg"
    assert client.post(photo, data=image.getvalue()).status_code == 200
    return photo


def test_projects(client):
    first, second = create(client), create(client)
    assert len(client.get(URL).json["projects"]) == 2
    path = settings.DATA / "results" / "pm" / first.split("=")[-1] / "devices"
    assert sorted(d.name for d in path.iterdir()) == ["0001-SW1", "0002-SW1"]
    photo = upload(client, first)
    content = client.get(photo).data
    assert Image.open(BytesIO(content)).format == "PNG"
    assert (path / "0001-SW1" / "physical-front.png").read_bytes() == content
    assert client.post(photo, data=b"bad image").status_code == 400
    assert client.get(photo).data == content
    assert client.get(photo.replace(first, second)).status_code == 400
    assert client.get(photo.replace("0001-SW1", "../")).status_code == 400
    assert client.get(photo.replace("front", "side")).status_code == 400
    assert (
        client.post(first, json={"action": "collect", "workers": 1}).status_code == 400
    )


def test_delete_project(client):
    first, second = create(client), create(client)
    first_id, second_id = (url.split("=")[-1] for url in (first, second))
    root = settings.DATA / "results" / "pm"
    upload(client, first)
    second_photo = upload(client, second)
    assert client.post(first, json={"action": "report"}).status_code == 200
    assert client.post(first, json={"action": "delete"}).status_code == 409
    job = service.tick(time.time())
    assert client.post(first, json={"action": "delete"}).status_code == 409
    service.run_job(job)
    assert (root / first_id / job / "PM-report.docx").is_file()
    assert client.post(first, json={"action": "delete"}).json == {"deleted": True}
    assert not (root / first_id).exists()
    assert not (root / (".deleting-" + first_id)).exists()
    assert client.get(first).status_code == 400
    assert client.get(first + "&id=" + job + "&file=0").status_code == 400
    assert [p["id"] for p in client.get(URL).json["projects"]] == [second_id]
    assert client.get(second_photo).status_code == 200
    with service.database() as db:
        assert not db.execute("SELECT id FROM runs WHERE id=?", (job,)).fetchone()


def test_video(client, tmp_path):
    video = tmp_path / "clip.3gp"
    subprocess.run(
        [
            imageio_ffmpeg.get_ffmpeg_exe(),
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=red:size=160x120:rate=5",
            "-t",
            "1",
            "-c:v",
            "mpeg4",
            "-f",
            "3gp",
            str(video),
        ],
        check=True,
        timeout=20,
    )
    photo = create(client) + "&device=0002-SW1&photo=back&ext=3gp"
    assert client.post(photo, data=video.read_bytes()).status_code == 200
    assert Image.open(BytesIO(client.get(photo).data)).getpixel((1, 1))[0] > 240


def test_matching():
    inventory = devices(CSV)
    tower = LOGIN.replace("ssh,", "ssh,extra,").replace("192.0.2.1,", "192.0.2.2,")
    result, ambiguous = match_credentials("\n".join([LOGIN, tower, LOGIN]), inventory)
    assert ambiguous == ["0001-SW1"]
    assert list(result) == ["0002-SW1"]
    with pytest.raises(settings.Invalid):
        match_credentials(LOGIN.replace("192.0.2.1,", "192.0.2.3,"), inventory)


class Device:
    def send_command(self, cmd):
        return {
            "show version": "Cisco IOS XE Software, Version 17.9\nSW1 uptime is 37 days",
            "show proc cpu plat | in CPU": "CPU utilization for five seconds: 21%",
            "show clock": "10:00:00",
        }.get(cmd, "Sample output")

    send_command_timing = send_command

    def disconnect(self):
        pass


@pytest.mark.parametrize("platform", ["cisco_nxos", "cisco_apic"])
def test_partial_evidence(platform, tmp_path, monkeypatch):
    class Nexus(Device):
        def send_command(self, cmd):
            return {
                "show system resources": "CPU states : 3% user, 1% kernel, 96% idle\nMemory usage: 1000K total, 200K used",
                "show version": "NXOS: version 10.2\nkickstart: version 15.1\nKernel uptime is 2 days",
                "dir": "3000000000 bytes used",
                "df -H": "/dev/example 10G 2G 8G 20% /bootflash",
                "show environment fan": "% Invalid command",
            }.get(cmd, "Test")

    monkeypatch.setattr(capture, "connect_to_device", lambda device: Nexus())
    monkeypatch.setattr(capture, "event_history", lambda device: "Example event")
    folder = tmp_path / "evidence"
    result = capture.capture(
        {
            "device_type": platform,
            "hostname": "SW1",
            "gateway": "",
            "leaf": "101",
            "apic": "192.0.2.4",
        },
        folder,
    )
    assert result["state"] == "Partial"
    assert result["missing"] == ["environment_fan"]
    assert result["cpu"] == "4.00%" and result["mem"] == "20.00%"
    assert result["storage"] == ("3 GB" if platform == "cisco_nxos" else "20% Used")
    assert (folder / "show_logg.png").is_file()


def test_photo_only_report(client):
    url = create(client)
    image = BytesIO()
    Image.new("RGB", (100, 60), "blue").save(image, "PNG")
    photo = url + "&device=0001-SW1&photo=back&ext=png"
    assert client.post(photo, data=image.getvalue()).status_code == 200
    assert client.post(url, json={"action": "report"}).status_code == 200
    job = service.tick(time.time())
    service.run_job(job)
    report = client.get(url + "&id=" + job + "&file=0")
    document = Document(BytesIO(report.data))
    assert len(document.inline_shapes) == 1
    assert document._element.xml.count("Photo pending") == 3
    assert document._element.xml.count("Not collected") == 2


@pytest.mark.parametrize(
    "hostname,version", [("HQ-C8500-01", "IOS XE"), ("core", "Cisco C9500-48Y4C")]
)
def test_platform_evidence(tmp_path, monkeypatch, hostname, version):
    commands = []

    class Router(Device):
        def send_command(self, cmd):
            commands.append(cmd)
            return version if cmd == "show version" else "Example"

    monkeypatch.setattr(capture, "connect_to_device", lambda d: Router())
    result = capture.capture(
        dict(hostname=hostname, device_type="cisco_xe", gateway=""), tmp_path / "router"
    )
    assert result["state"] == "Collected"
    assert commands.count("show platform") == 1
    assert not any(cmd.startswith("show environment") for cmd in commands)
    assert (tmp_path / "router" / "environment_power.png").is_file()


def test_manual_evidence_and_template(client):
    from pm.projects import MANUAL

    url = create(client)
    custom = Document()
    custom.add_paragraph(
        "{% for dev in devices %}{{ dev.hostname }} {{ dev.pic_version }}{% endfor %}"
    )
    buf = BytesIO()
    custom.save(buf)
    template = url + "&template=1"
    assert client.post(template, data=buf.getvalue()).status_code == 200
    assert client.post(template, data=b"invalid").status_code == 400
    assert client.get(template).data == buf.getvalue()
    photo = BytesIO()
    Image.new("RGB", (60, 40), "green").save(photo, "PNG")
    target = url + "&device=0001-SW1"
    for slot in MANUAL:
        assert (
            client.post(
                target + "&ext=png&photo=" + slot, data=photo.getvalue()
            ).status_code
            == 200
        )
    detail = client.get(url).json
    assert all(detail["devices"][0]["manual"].values())
    assert not any(detail["devices"][1]["manual"].values())
    assert client.post(url, json={"action": "report"}).status_code == 200
    job = service.tick(time.time())
    service.run_job(job)
    result = client.get(url + "&id=" + job + "&file=0")
    assert len(Document(BytesIO(result.data)).inline_shapes) == 1
    assert (
        client.post(
            target, json={"action": "clear-evidence", "slot": "show_version_gui"}
        ).status_code
        == 200
    )
    assert client.get(target + "&photo=show_version_gui").status_code == 400
    assert client.post(url, json={"action": "reset-template"}).status_code == 200
    assert client.get(url).json["template"] == "device.docx"
    generic = client.get(template)
    assert generic.status_code == 200
    assert "dev.hostname" in Document(BytesIO(generic.data))._element.xml
    assert client.post(template, data=generic.data).status_code == 200


def test_pm_jobs(client, monkeypatch):
    monkeypatch.setattr(capture, "connect_to_device", lambda device: Device())
    url = create(client)
    upload(client, url)
    assert (
        client.post(
            url, json={"action": "credentials", "credentials": LOGIN}
        ).status_code
        == 200
    )
    detail = client.get(url)
    assert [d["ready"] for d in detail.json["devices"]] == [True, False]
    assert b"sample-secret" not in detail.data
    assert b"sample-secret" not in (settings.DATA / "automation.sqlite").read_bytes()
    assert client.post(url, json={"action": "collect", "workers": 2}).status_code == 200
    assert client.post(url, json={"action": "report"}).status_code == 409
    job = service.tick(time.time())
    service.run_job(job)
    detail = client.get(url).json
    assert detail["devices"][0]["stats"]["cpu"] == "21%"
    assert detail["jobs"][0]["status"] == "success"
    archive = client.get(url + "&id=" + job + "&file=0")
    assert "0001-SW1/show_version.png" in ZipFile(BytesIO(archive.data)).namelist()
    assert client.post(url, json={"action": "report"}).status_code == 200
    job = service.tick(time.time())
    monkeypatch.setenv("AUTOMATION_DATA", str(settings.DATA))
    subprocess.run([sys.executable, service.__file__, job], check=True, timeout=60)
    report = client.get(url + "&id=" + job + "&file=0")
    assert client.get(create(client) + "&id=" + job + "&file=0").status_code == 400
    document = Document(BytesIO(report.data))
    assert len(document.inline_shapes) >= 3
    text = document._element.xml
    for expected in ("A &amp; B", "21%", "Photo pending", "Not collected", "Collected"):
        assert expected in text
    assert "sample-secret" not in text
