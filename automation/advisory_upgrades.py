"""Releases Cisco TAC recommends per model, and the releases an upgrade must pass.

Copied by hand from the linked Cisco pages on 18 December 2026. Compare with the release
notes of the target version before an upgrade.
"""

import re

from advisory_feed import release_key

REVIEWED = "18 December 2026"
SUPPORT = "https://www.cisco.com/c/en/us/support/docs/"
C2960 = SUPPORT + (
    "switches/catalyst-6500-series-switches/"
    "214946-recommended-releases-for-catalyst-2960-3.html"
)
ROUTERS = SUPPORT + (
    "ios-nx-os-software/ios-xe-16/215567-recommended-releases-for-asr1000-isr400.html"
)
# Model, recommended release, note, source. The first match is used.
RECOMMENDED = [
    (r"^C1000", "15.2(7)E13", "", C2960),
    (
        r"^WS-C2960(?:XR?-|\+|L|-L)|2960L",
        "15.2(7)E13",
        "Software maintenance has ended, so plan a replacement",
        C2960,
    ),
    (r"^WS-C2960-", "", "End of life without a recommended release. Replace it", C2960),
    (
        r"^C9[235]\d\d",
        "17.15.6",
        "17.18.4 is also recommended",
        SUPPORT
        + "switches/catalyst-9300-series-switches/"
        + "214814-recommended-releases-for-catalyst-9200-9.html",
    ),
    (r"^C11\d", "17.15.6", "17.12.8 is also recommended", ROUTERS),
    (r"^ISR4", "17.12.8", "17.9.10 is also recommended", ROUTERS),
    (
        r"^C9800",
        "17.18.5",
        "",
        SUPPORT
        + "wireless/catalyst-9800-series-wireless-controllers/"
        + "214749-tac-recommended-ios-xe-builds-for-wirele.html",
    ),
    (
        r"^C89|^CISCO(?:19|8)",
        "",
        "IOS 15.9(3)M is end of sale. Cisco suggests a move to an IOS XE platform",
        "https://www.cisco.com/c/en/us/products/collateral/ios-nx-os-software/"
        "ios-15-3m-t/15-9-3-m-software-release-eol.html",
    ),
]
# Model, first and last running release, lowest target, release to pass.
STEPS = [
    (r"^C11\d", "16.0", "17.4.99", "17.11.99", "17.9.x"),
    (r"^C9800", "16.0", "17.2.99", "17.3", "17.3.5 or later"),
    (r"^C9800", "17.4", "17.5.99", "17.6", "17.6.x"),
    (r"^C9800", "16.0", "17.9.5.99", "17.15", "17.9.6, 17.9.7 or 17.12.x"),
    (r"^C9800", "17.10", "17.11.99", "17.13", "17.12.x"),
    (r"^C9800", "17.12", "17.14.99", "17.18", "17.15.4d (only with ISSU)"),
]
# Model, lowest target, what to check first.
CHECKS = [
    (r"^C11\d", "17.5", "Needs ROMMON 17.5(1r) or later"),
    (r"^ISR4", "17.0", "Needs ROMMON 16.12(2r) or later"),
]


def recommend(model, version):
    """(recommended release, releases to pass, note, source) for one device."""
    match = next((r for r in RECOMMENDED if re.search(r[0], model, re.I)), None)
    if not match:
        return "", "", "", ""
    _, target, note, source = match
    if not target:
        return "", "", note, source
    current, goal = release_key(version), release_key(target)
    if current >= goal:
        return target, "", "Already at this release or later", source
    path = [
        step
        for pattern, first, last, lowest, step in STEPS
        if re.search(pattern, model, re.I)
        and release_key(first) <= current <= release_key(last)
        and goal >= release_key(lowest)
    ]
    notes = [note] + [
        text
        for pattern, lowest, text in CHECKS
        if re.search(pattern, model, re.I) and goal >= release_key(lowest)
    ]
    return target, " > ".join(path), ". ".join(filter(None, notes)), source
