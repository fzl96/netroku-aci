"""Dedicated worker for app-managed legacy collection."""

import hashlib
import hmac
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from threading import Event, Thread
from time import monotonic, sleep

import requests
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from legacy_collector import Device, DeviceWork, FeatureFailure, collect_device_work

POLL_SECONDS = 10
HEARTBEAT_SECONDS = 20
LEASE_GRACE_SECONDS = 240
MAX_REPORTED_FAILURES = 200


def worker_token(key):
    return hmac.new(key, b"netroku-legacy-worker-v1", hashlib.sha256).hexdigest()


def decrypt_credential(key, encoded):
    iv, tag, ciphertext = (bytes.fromhex(part) for part in encoded.split(":"))
    return AESGCM(key).decrypt(iv, ciphertext + tag, None).decode("utf-8")


class CollectionClient:
    def __init__(self, base_url, key):
        self.base_url = base_url.rstrip("/")
        self.headers = {"Authorization": f"Bearer {worker_token(key)}"}

    def request(self, session, path, payload):
        return session.post(
            self.base_url + path,
            headers=self.headers,
            json=payload,
            timeout=(10, 30),
            allow_redirects=False,
        )

    def control(self, action, **payload):
        response = self.request(
            requests, "/api/internal/legacy-collection", {"action": action, **payload}
        )
        if response.status_code == 409:
            return None
        if response.status_code != 200:
            raise requests.RequestException(f"Unexpected worker status {response.status_code}")
        return response.json()

    def publish(self, session, feature, payload, lost):
        for attempt in range(3):
            if lost.is_set():
                return False
            try:
                response = self.request(session, f"/api/ingest/legacy/{feature}", payload)
                if response.status_code in (200, 201):
                    return True
                if response.status_code != 429 and response.status_code < 500:
                    return False
            except requests.RequestException:
                pass
            if attempt < 2 and lost.wait(2 ** attempt):
                return False
        return False


def keep_lease(client, run_id, done, lost):
    renewed_at = monotonic()
    while not done.wait(HEARTBEAT_SECONDS):
        try:
            if client.control("renew", runId=run_id) is None:
                lost.set()
                return
            renewed_at = monotonic()
        except (requests.RequestException, ValueError):
            if monotonic() - renewed_at >= LEASE_GRACE_SECONDS:
                lost.set()
                return


def run_device(row, run, client, key, lost, collector=collect_device_work):
    if lost.is_set():
        return 0, []
    identity = row["device"]
    monitor = row["mode"] in ("monitor", "all")
    endpoint = row["mode"] in ("endpoint", "all")
    arp = run["arpLookup"]
    failures = []
    if endpoint and not arp:
        failures.append(FeatureFailure("endpoints", "arp"))
        endpoint = False
    features = (["health", "interfaces"] if monitor else []) + (["endpoints"] if endpoint else [])
    if not features:
        return 0, failures

    try:
        device = Device(
            site=identity["site"],
            hostname=identity["hostname"],
            management_ip=row["managementIp"],
            device_type=row["deviceType"],
            username=decrypt_credential(key, row["encUsername"]),
            password=decrypt_credential(key, row["encPassword"]),
        )
    except Exception:
        return 0, failures + [FeatureFailure(feature, "credentials") for feature in features]

    try:
        result = collector(DeviceWork(device, monitor, endpoint), arp or {}, run["runId"], run["collectedAt"])
    except Exception:
        return 0, failures + [FeatureFailure(feature, "collect") for feature in features]

    failures.extend(result.failures)
    published = 0
    with requests.Session() as session:
        for feature, payload in result.payloads.items():
            if client.publish(session, feature, payload, lost):
                published += 1
            else:
                failures.append(FeatureFailure(feature, "publish"))
    return published, failures


def collect_run(run, client, key, workers):
    run_id = run["runId"]
    done = Event()
    lost = Event()
    heartbeat = Thread(target=keep_lease, args=(client, run_id, done, lost), daemon=True)
    heartbeat.start()
    try:
        rows = run["devices"]
        published = 0
        failure_count = 0
        failures = []
        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures = {executor.submit(run_device, row, run, client, key, lost): row for row in rows}
            for future in as_completed(futures):
                count, device_failures = future.result()
                published += count
                failure_count += len(device_failures)
                identity = futures[future]["device"]
                for failure in device_failures[:MAX_REPORTED_FAILURES - len(failures)]:
                    failures.append({
                        **identity,
                        "feature": failure.feature,
                        "reason": failure.reason,
                    })

        result = {
            "devices": len(rows),
            "published": published,
            "failureCount": failure_count,
            "failures": failures,
        }
        for attempt in range(3):
            if lost.is_set():
                return
            try:
                finished = client.control("finish", runId=run_id, result=result)
                if finished:
                    print(f"Legacy collection finished: {published} saved, {failure_count} failed", flush=True)
                return
            except (requests.RequestException, ValueError):
                if attempt < 2:
                    sleep(2 ** attempt)
        print("Legacy collection result could not be recorded", flush=True)
    finally:
        done.set()
        heartbeat.join()


def main():
    key = bytes.fromhex(os.environ["ENCRYPTION_KEY"])
    if len(key) != 32:
        raise SystemExit("ENCRYPTION_KEY must be a 32-byte hex key.")
    client = CollectionClient(os.environ["LEGACY_APP_URL"], key)
    workers = int(os.environ.get("LEGACY_COLLECTION_WORKERS", "20"))
    if not 1 <= workers <= 50:
        raise SystemExit("LEGACY_COLLECTION_WORKERS must be between 1 and 50.")
    os.environ["NET_TEXTFSM"] = str(Path(__file__).with_name("legacy_templates"))
    print("Legacy collection worker started", flush=True)
    while True:
        try:
            claimed = client.control("claim")
            if claimed and claimed["run"]:
                collect_run(claimed["run"], client, key, workers)
        except (requests.RequestException, ValueError):
            print("Legacy collection could not reach the app or received an invalid response", flush=True)
        sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
