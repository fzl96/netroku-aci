"""Device list from Cisco Catalyst Center (DNA Center). Read-only and kept in memory only."""

import threading
import time

import requests
import urllib3

import access

SKIP = ("Unified AP", "Wireless Sensor")
KINDS = {
    "Switches and Hubs": "Switch",
    "Routers": "Router",
    "Wireless Controller": "Controller",
}
PAGE = 500
PAUSE = 0.4  # The intent API limits its request rate.


class DnacError(Exception):
    """A reason that is safe to show."""


class Client:
    def __init__(self, url, username, password):
        self.url, self.login_data = url, (username, password)
        self.session = requests.Session()
        self.session.trust_env = False
        # Appliances normally use a self-signed certificate.
        self.session.verify = False
        urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

    def request(self, method, path, **options):
        try:
            # A redirect must not carry the account to another address.
            return self.session.request(
                method, self.url + path, timeout=60, allow_redirects=False, **options
            )
        except requests.RequestException as exc:
            raise DnacError("Catalyst Center is unreachable") from exc

    def login(self):
        # One attempt only, so a wrong password cannot lock the account.
        reply = self.request(
            "POST", "/dna/system/api/v1/auth/token", auth=self.login_data
        )
        if reply.status_code in (401, 403):
            raise DnacError("Catalyst Center rejected the account")
        try:
            self.session.headers["X-Auth-Token"] = reply.json()["Token"]
        except (ValueError, KeyError, TypeError) as exc:
            raise DnacError("Catalyst Center sign-in failed") from exc

    def get(self, path):
        for attempt in range(5):
            time.sleep(PAUSE)
            reply = self.request("GET", path)
            if reply.status_code == 429 and attempt < 4:
                wait = reply.headers.get("Retry-After", "")
                time.sleep(min(int(wait) if wait.isdigit() else 10 * (attempt + 1), 60))
                continue
            break
        if reply.status_code != 200:
            raise DnacError(f"Catalyst Center answered HTTP {reply.status_code}")
        try:
            return reply.json()
        except ValueError as exc:
            raise DnacError("Catalyst Center sent an unreadable answer") from exc

    def devices(self):
        found, offset = [], 1
        while True:
            path = f"/dna/intent/api/v1/network-device?offset={offset}&limit={PAGE}"
            batch = self.get(path).get("response") or []
            found += batch
            if len(batch) < PAGE:
                return found
            offset += PAGE

    def sites(self):
        return self.get("/dna/intent/api/v1/site").get("response") or []

    def members(self, site):
        try:
            groups = self.get(f"/dna/intent/api/v1/membership/{site}").get("device")
            items = [d for g in groups or [] for d in g.get("response") or []]
        except DnacError:  # Newer releases use another path.
            path = (
                f"/dna/intent/api/v1/site-member/{site}/member?memberType=networkdevice"
            )
            items = self.get(path).get("response") or []
        return [d.get("instanceUuid") or d.get("id") for d in items]


def slim(device):
    """The fields the picker shows, or None for devices without an IOS command line."""
    ip, family = str(device.get("managementIpAddress") or ""), device.get("family")
    if not access.is_address(ip) or family in SKIP:
        return None
    if family == "Wireless Controller" and "IOS" not in (
        device.get("softwareType") or ""
    ):
        return None
    return {
        "id": device.get("id") or device.get("instanceUuid") or "",
        "ip": ip,
        "hostname": device.get("hostname") or ip,
        "kind": KINDS.get(family, "Other"),
        "model": device.get("platformId") or "",
        "version": device.get("softwareVersion") or "",
        "reachable": device.get("reachabilityStatus") != "Unreachable",
        "site": "",
    }


class Directory:
    """One list for the lifetime of the worker, refreshed on request."""

    def __init__(self):
        self.lock = threading.Lock()
        self.state = {"busy": False, "note": "", "error": "", "time": None}
        self.items = []

    def snapshot(self):
        with self.lock:
            hidden = [{k: v for k, v in d.items() if k != "id"} for d in self.items]
            return {**self.state, "devices": hidden}

    def update(self, **values):
        with self.lock:
            self.state.update(values)

    def clear(self):
        with self.lock:
            self.items = []
            self.state.update(note="", error="", time=None)

    def start(self, login):
        with self.lock:
            if self.state["busy"]:
                return False
            self.state.update(busy=True, note="Signing in", error="")
        threading.Thread(target=self.fetch, args=(login,), daemon=True).start()
        return True

    def fetch(self, login):
        try:
            client = Client(login["url"], login["username"], login["password"])
            client.login()
            self.update(note="Reading devices")
            found = {}
            for device in map(slim, client.devices()):
                if device:
                    found.setdefault(device["ip"], device)
            with self.lock:
                self.items = sorted(found.values(), key=lambda d: d["hostname"].lower())
            note = self.locate(client)
            self.update(busy=False, note=note, time=time.time())
        except DnacError as exc:
            self.update(busy=False, note="", error=str(exc))
        except Exception:
            self.update(busy=False, note="", error="The device list could not be read")

    def locate(self, client):
        """Fill in the deepest site of each device. The list stays usable without it."""
        try:
            sites = client.sites()
        except DnacError:
            return "Locations could not be read"
        known, failed = {d["id"]: d for d in self.items}, 0
        for number, site in enumerate(sites, 1):
            name = site.get("siteNameHierarchy") or site.get("name") or ""
            name = name.removeprefix("Global/")
            if name == "Global" or not site.get("id"):
                continue
            self.update(note=f"Reading locations {number}/{len(sites)}")
            try:
                members = client.members(site["id"])
            except DnacError:
                failed += 1
                if failed >= 3 and failed == number:
                    return "Locations could not be read"
                continue
            with self.lock:
                for identifier in members:
                    device = known.get(identifier)
                    if device and len(name) > len(device["site"]):
                        device["site"] = name
        return f"{failed} locations could not be read" if failed else ""
