"""Validate operator input once, before accepting a schedule or replacing credentials."""

import csv
import io
import os
import re
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import access
import options

DATA = Path(os.getenv("AUTOMATION_DATA", "data")).resolve()
ZONE = os.getenv("AUTOMATION_TIMEZONE", "Asia/Jakarta")
BACKUP = "site;hostname;description;device_type;ip;username;password"
HEALTH = "hostname;ip;device_type;username;password"
HEALTH_GROUPS = {"health-aci": "APIC", "health-legacy": "Devices"}
FORMATS = {
    "backup": {
        "DC": BACKUP,
        "HO": BACKUP,
        "Branch": BACKUP,
        "APIC": "site;device;ip;username;password",
    },
    **{feature: {group: HEALTH} for feature, group in HEALTH_GROUPS.items()},
    # These take typed addresses, so only the name of each worker pool matters.
    "branch-audit": {"Devices": ""},
    "branch-discovery": {"Routers": "", "Head office": ""},
    "cutover": {"Devices": ""},
    "security-advisories": {"Devices": ""},
    "wlc-checklist": {"Controllers": ""},
}


def health_feature(device):
    return "health-aci" if "apic" in device["device_type"] else "health-legacy"


class Invalid(ValueError):
    pass


def roots():
    result = [str(DATA / "results")]
    for root in os.getenv("AUTOMATION_BACKUP_ROOTS", "").split(";"):
        if root and Path(root).is_absolute():
            result.append(str(Path(root).resolve()))
    return result


def output_base(feature, config):
    root = config.get("root", roots()[0])
    if root not in (roots() if feature == "backup" else roots()[:1]):
        raise Invalid("Storage root unavailable. Check the mounted volume.")
    if root != roots()[0] and not Path(root).is_dir():
        raise Invalid("External backup directory is missing. Check the mounted volume.")
    folder = config.get("folder", "")
    if not isinstance(folder, str) or (
        folder and not re.fullmatch(r"[\w-]+(?:/[\w-]+)*", folder)
    ):
        raise Invalid(
            "Use letters, numbers, underscores, dashes and / between folder names."
        )
    base = (Path(root) / folder / feature).resolve()
    if not base.is_relative_to(root):
        raise Invalid("Invalid storage path.")
    return base


def inventory(feature, group, text):
    fmt = HEALTH if feature == "health" else FORMATS[feature][group]
    columns = fmt.split(";")
    devices, seen = [], {}
    backup_names = {}
    if not isinstance(text, str) or "\x00" in text or "\ufffd" in text:
        raise Invalid(f"{group} requires a UTF-8 CSV.")
    text = text.lstrip("\ufeff")
    first = next((l for l in text.splitlines() if l.strip()), "")
    delimiter = ";" if first.count(";") >= len(columns) - 1 else ","
    reader = csv.reader(io.StringIO(text), delimiter=delimiter, strict=True)
    try:
        for row in reader:
            if not row or (len(row) == 1 and not row[0].strip()):
                continue
            error = f"{group}, line {reader.line_num}"
            if not devices and [s.strip().lower() for s in row] == columns:
                continue
            if len(row) != len(columns):
                raise Invalid(f"{error} needs {fmt}.")
            device = dict(zip(columns, row))
            for key, value in device.items():
                if key != "password":
                    device[key] = value.strip()
                if key != "description" and not device[key]:
                    raise Invalid(f"{error} is missing {key}.")
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]{0,252}", device["ip"]):
                raise Invalid(f"{error} requires an IP address or DNS name.")
            if "device_type" in device:
                kind = device["device_type"].lower()
                if not re.fullmatch(r"[a-z0-9_]+", kind) or (
                    feature != "health"
                    and ("apic" in kind) != (feature == "health-aci")
                ):
                    raise Invalid(
                        f"{error} requires the matching platform. Use apic for ACI health."
                    )
                device["device_type"] = kind
            if device.get("site", "").startswith("HO/"):
                device["site"] = device["site"].replace("/", "_")
            name = device.get("hostname") or device.get("device") or device.get("site")
            site = device.get("site", "")
            for label in [site or "site", name]:
                if not re.fullmatch(r"[\w][\w .()-]{0,99}", label) or label.endswith(
                    "."
                ):
                    raise Invalid(f"{error} contains an invalid site or device name.")
            if feature == "backup":
                label = (site.casefold(), name.casefold())
                identity = (*label, device["ip"].casefold())
                if identity in seen:
                    line, previous = seen[identity]
                    if device == previous:
                        continue
                    raise Invalid(
                        f"{error} conflicts with line {line}. Check the site, device and IP."
                    )
                backup_names.setdefault(label, []).append(device)
            else:
                identity = (health_feature(device), name[:31].casefold())
            if identity in seen:
                raise Invalid(
                    f"{error} duplicates a device or Excel sheet name from line {seen[identity][0]}."
                )
            seen[identity] = reader.line_num, device
            devices.append(device)
    except csv.Error as exc:
        raise Invalid(f"{group}, line {reader.line_num} has invalid quoting.") from exc
    if not devices:
        raise Invalid(f"{group} has no devices.")
    for matches in backup_names.values():
        if len(matches) > 1:
            for device in matches:
                name = device.get("hostname") or device["device"]
                # @ cannot occur in a source device label.
                device["backup_name"] = name + "@" + device["ip"]
    return devices


def next_due(config, now):
    cadence = config["cadence"]
    if cadence == "manual":
        return None
    if cadence == "interval":
        return now + 60 * config["minutes"]
    local = datetime.fromtimestamp(now, ZoneInfo(ZONE))
    h, m = map(int, config["time"].split(":"))
    target = local.replace(hour=h, minute=m, second=0, microsecond=0)
    if cadence == "hourly":
        target = target.replace(hour=local.hour)
        if target <= local:
            target += timedelta(hours=1)
    elif cadence == "daily":
        if target <= local:
            target += timedelta(days=1)
    else:
        target += timedelta(days=(config["weekday"] - local.weekday()) % 7)
        if target <= local:
            target += timedelta(days=7)
    return target.timestamp()


def webex(feature, config):
    if feature not in ("backup", "health-legacy", "health-aci"):
        return "", ""
    if config.get("webex") == "off":
        return "", ""
    if config.get("webex") == "custom":
        return config.get("token", ""), config.get("room", "")
    prefix = "BACKUP" if feature == "backup" else "HEALTH"
    return tuple(
        os.getenv(f"{prefix}_WEBEX_{suffix}", "").strip()
        for suffix in ("TOKEN", "ROOM_ID")
    )


def public_settings(feature, config):
    defaults = dict(
        cadence="manual",
        time="23:30",
        weekday=0,
        minutes=60,
        root=roots()[0],
        folder="",
        webex="environment",
    )
    result = {k: config.get(k, v) for k, v in defaults.items()}
    result["workers"] = {
        group: config.get("workers", {}).get(group, 10) for group in FORMATS[feature]
    }
    result["counts"] = {k: len(v) for k, v in config.get("devices", {}).items()}
    if feature in access.TARGETS:
        saved = access.saved_targets(feature, config)
        result["counts"] = {k: len(v) for k, v in saved.items()}
        result["targets"] = [
            dict(key=key, label=label, text=access.as_text(saved.get(key, [])))
            for key, label in access.TARGETS[feature].items()
        ]
        result["choices"] = feature in access.DISCOVER
        result["source"] = config.get("source", "manual")
        result["discover"] = bool(config.get("discover"))
    result["options"] = options.public(feature, config.get("options", {}))
    result["ready"] = all(webex(feature, config))
    result["customSaved"] = bool(config.get("token") and config.get("room"))
    return result


def configure(feature, data, old):
    typed = feature in access.TARGETS
    if typed and isinstance(data, dict):
        data = {"workers": old.get("workers", {}), **data, "uploads": {}}
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("workers"), dict)
        or not isinstance(data.get("uploads"), dict)
    ):
        raise Invalid("Invalid settings.")
    config = public_settings(feature, old)
    for key in (
        "cadence",
        "time",
        "weekday",
        "minutes",
        "root",
        "folder",
        "webex",
    ):
        config[key] = data.get(key, config[key])
    for key in ("counts", "ready", "customSaved", "options", "targets", "choices"):
        config.pop(key, None)
    try:
        config["options"] = options.update(
            feature, data.get("options"), old.get("options", {})
        )
    except options.OptionError as exc:
        raise Invalid(str(exc)) from exc
    if feature == "cutover" and config["cadence"] != "manual":
        raise Invalid("Cutover only runs manually.")

    def number(n, low, high):
        return type(n) is int and low <= n <= high

    if (
        config["cadence"] not in ("manual", "hourly", "daily", "weekly", "interval")
        or not number(config["weekday"], 0, 6)
        or not number(config["minutes"], 5, 43200)
        or not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", str(config["time"]))
    ):
        raise Invalid("Choose a valid schedule and a 5–43200 minute interval.")
    if config["webex"] not in ("off", "environment", "custom"):
        raise Invalid("Invalid Webex setting.")
    if config["webex"] == "custom":
        for key in ("token", "room"):
            value = data.get(key, "")
            if (
                not isinstance(value, str)
                or len(value) > 4096
                or "\n" in value
                or "\r" in value
            ):
                raise Invalid("Invalid Webex credentials.")
            config[key] = value.strip() or old.get(key, "")
    devices = dict(old.get("devices", {}))
    for group in FORMATS[feature]:
        workers = data["workers"].get(group, 10)
        if not number(workers, 1, 100):
            raise Invalid(f"Choose 1–100 workers for {group}.")
        config["workers"][group] = workers
        if group in data["uploads"]:
            content = data["uploads"][group]
            if content is None:
                devices.pop(group, None)
            else:
                devices[group] = inventory(feature, group, content)
    if typed:
        config["targets"] = access.update_targets(feature, data.get("targets"), old)
        if config["cadence"] != "manual" and not any(config["targets"].values()):
            raise Invalid("Enter at least one address before scheduling.")
        if data.get("source") in ("manual", "dnac"):
            config["source"] = data["source"]
        if feature in access.DISCOVER and type(data.get("discover")) is bool:
            config["discover"] = data["discover"]
        # A list picked from Catalyst Center already has its switches.
        config["discover"] = config["discover"] and config["source"] == "manual"
    elif not devices:
        raise Invalid("Upload at least one inventory CSV.")
    else:
        config["devices"] = devices
    base = output_base(feature, config)
    try:
        base.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not os.access(base, os.W_OK):
            raise PermissionError
    except OSError as exc:
        raise Invalid(
            "Storage is not writable. Check the directory and volume permissions."
        ) from exc
    return config
