# Collection architecture

The target engine schedules Legacy and Netroku Backups independently. Legacy uses a single interval per collection configuration. Only reuse commands within one session when credentials, context, command and freshness agree. Keep collection settings in Inventory, parsed operational results in Legacy and encrypted command history in Backups. Compliance consumes only eligible verified configurations.

Onboard through shared physical, managed and bulk registration workflows. Legacy and Backup shortcuts should eventually invoke these same workflows. Support manual CSV and authorized discovery previews. Static and attribute-based groups can enroll through approval by default or explicitly opted-in policies. Resolve each service purpose by device override, highest-priority group policy, default, then disabled. Surface conflicts before activation.

Resolve encrypted profiles by service override, device default, group policy, then unconfigured. Support password, optional enable secret, private key and API profiles. Do not try arbitrary credentials when configuration is absent. Keep migrated credentials device-specific until explicitly consolidated. Limit workers to assigned zones and required credentials.

Start in one default zone. Introduce the shared scheduler in stages with one active worker owner per device and service. Phase 1 makes no changes to scheduling or credential delivery.
