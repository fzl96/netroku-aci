"""Cisco's public advisory list. It needs no account, and no device data is ever sent.

`advisory_feed.json.gz` holds the index up to the day it was built. A run then only asks
for advisories Cisco published or updated since. Affected versions come from the CSAF
file of each advisory.
"""

import gzip
import json
import re
import time
from pathlib import Path

import requests

LIST_URL = "https://sec.cloudapps.cisco.com/security/center/publicationService.x"
CSAF_URL = (
    "https://sec.cloudapps.cisco.com/security/center/contentjson/"
    "CiscoSecurityAdvisory/{0}/csaf/{0}.json"
)
PAGE_URL = (
    "https://sec.cloudapps.cisco.com/security/center/content/CiscoSecurityAdvisory/{}"
)
BUNDLED = Path(__file__).with_name("advisory_feed.json.gz")
PAUSE_SECONDS = 0.4
PAGE = 100
# IOS trains Cisco still releases. A version missing from the list can simply be new.
CURRENT_TRAINS = ("15.2(7)e", "15.2(8)e", "15.9(3)m")


def normal(version):
    """One spelling: 17.09.04a is listed as 17.9.4a, and 03.16.04b.S as 3.16.4bS."""
    version = version.strip().lower()
    version = re.sub(r"^(\d+\.\d+\.\d+[a-z]*)\.([a-z]+)$", r"\1\2", version)
    if re.fullmatch(r"\d+(?:\.\d+)+[a-z]*", version):
        version = ".".join(re.sub(r"^0+(?=\d)", "", p) for p in version.split("."))
    return version


def release_key(version):
    """Sort key for versions such as 17.9.4a and 15.2(7)E12."""
    return [
        (0, int(part), "") if part.isdigit() else (1, 0, part)
        for part in re.findall(r"\d+|[a-z]+", normal(version))
    ]


def train(version):
    """Releases that upgrade within one train: 17.9 or 15.2(7)e."""
    match = re.match(r"\d+\.\d+(?:\(\d+[a-z]*\)[a-z]+)?", version, re.I)
    return re.sub(r"(\d)[a-z]\)", r"\1)", match[0]).lower() if match else version


def family(name):
    name = name.lower().strip()
    if "ios xr" in name or "sd-wan" in name:
        return ""
    if "ios xe" in name:
        return "iosxe"
    if re.fullmatch(r"(?:cisco )?ios(?: software)?", name):
        return "ios"
    return "nxos" if re.fullmatch(r"(?:cisco )?nx-os software", name) else ""


def affected(document):
    """{OS type: affected versions} from one CSAF document."""
    products = {}

    def walk(node, name):
        for branch in node.get("branches") or []:
            title = branch.get("name") or ""
            group = title if branch.get("category") == "product_family" else name
            if product := branch.get("product"):
                label = product.get("name") or title
                products[product["product_id"]] = group, label
            walk(branch, group)

    tree = document.get("product_tree") or {}
    walk(tree, "")
    for link in tree.get("relationships") or []:
        # "NX-OS 9.3(1) installed on Nexus 9000". MDS and UCS are other products.
        software = products.get(link.get("product_reference"), ("", ""))
        host = products.get(link.get("relates_to_product_reference"), ("", ""))[1]
        if family(software[0]) != "nxos" or "nexus" in host.lower():
            products[link["full_product_name"]["product_id"]] = software
    found = {}
    for vulnerability in document.get("vulnerabilities") or []:
        status = vulnerability.get("product_status") or {}
        for identifier in status.get("known_affected") or []:
            group, version = products.get(identifier, ("", ""))
            if (kind := family(group)) and re.match(r"\d", version):
                found.setdefault(kind, set()).add(normal(version))
    return {kind: sorted(found[kind], key=release_key) for kind in sorted(found)}


def load(saved):
    """The saved index, or the bundled one when that is newer."""
    bundled = json.loads(gzip.decompress(BUNDLED.read_bytes()))
    try:
        index = json.loads(saved.read_text(encoding="utf8"))
    except (OSError, ValueError):
        return bundled
    return index if index["updated"] >= bundled["updated"] else bundled


def entry(row, versions):
    return {
        "title": row.get("title") or "",
        "severity": row.get("severity") or "",
        "cves": row.get("cve") or "",
        "first": (row.get("firstPublished") or "")[:10],
        "last": row.get("lastPublished") or "",
        "versions": versions,
    }


def fetch(http, url, **params):
    # The service only accepts commas between type numbers as they are.
    query = "&".join(f"{key}={value}" for key, value in params.items())
    for attempt in range(3):
        try:
            response = http.get(url + ("?" + query if query else ""), timeout=60)
            response.raise_for_status()
            return response.json()
        except (requests.RequestException, ValueError):
            if attempt == 2:
                raise
            time.sleep(3 * (attempt + 1))


def update(index, http=None):
    """Add what Cisco published or changed since the index. Returns failed identifiers."""
    http = http or requests.Session()
    rows, offset, since = {}, 0, index["updated"]
    waiting = index.get("retry", {})
    while True:
        page = fetch(
            http,
            LIST_URL,
            criteria="exact",
            limit=PAGE,
            offset=offset,
            publicationTypeIDs="1,3",
            sort="-last_published",
        )
        new = [r for r in page or [] if (r.get("lastPublished") or "") > since]
        rows.update({r["identifier"]: r for r in new if r.get("identifier")})
        offset += PAGE
        if not page or len(new) < len(page):
            break
        time.sleep(PAUSE_SECONDS)
    failed = {}
    for identifier, row in {**waiting, **rows}.items():
        if not re.fullmatch(r"[\w.-]+", identifier):
            continue
        try:
            versions = affected(fetch(http, CSAF_URL.format(identifier)))
        except (requests.RequestException, ValueError, KeyError):
            failed[identifier] = row
            continue
        finally:
            time.sleep(PAUSE_SECONDS)
        index["advisories"].pop(identifier, None)
        if versions:
            index["advisories"][identifier] = entry(row, versions)
    index["updated"] = max([since, *(r["lastPublished"] for r in rows.values())])
    index["retry"] = failed
    return sorted(failed)


def by_version(index):
    """{(OS type, version): advisory identifiers}."""
    found = {}
    for identifier, item in index["advisories"].items():
        extra = index.get("extra", {}).get(identifier, {})
        for source in (item["versions"], extra):
            for kind, versions in source.items():
                for version in versions:
                    found.setdefault((kind, version), set()).add(identifier)
    return found


def unlisted(kind, version, known):
    """Whether a version that should be in Cisco's public data is missing from it.

    Such a version must never be reported as clean. A recent release without
    advisories yet is normal and is not covered.
    """
    version = normal(version)
    if (kind, version) in known:
        return False
    if kind == "ios":
        return train(version) not in CURRENT_TRAINS
    older, newer = set(), set()
    for (other, name), identifiers in known.items():
        if other == kind and train(name) == train(version):
            earlier = release_key(name) < release_key(version)
            (older if earlier else newer).update(identifiers)
    # Versions before and after it share advisories, so it should have them too.
    return len(older & newer) >= 3
