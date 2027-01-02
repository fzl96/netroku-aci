# Collection architecture

The target engine schedules Legacy and Netroku Backups independently. Legacy uses a single interval per collection configuration. Only reuse commands within one session when credentials, context, command and freshness agree. Keep collection settings in Inventory, parsed operational results in Legacy and encrypted command history in Backups. Compliance consumes only eligible verified configurations.

Onboard through shared physical, managed and bulk registration workflows. Legacy and Backup shortcuts should eventually invoke these same workflows. Support manual CSV and authorized discovery previews. Static and attribute-based groups can enroll through approval by default or explicitly opted-in policies. Resolve each service purpose by device override, highest-priority group policy, default, then disabled. Surface conflicts before activation.

Resolve encrypted profiles by service override, device default, group policy, then unconfigured. Support password, optional enable secret, private key and API profiles. Do not try arbitrary credentials when configuration is absent. Keep migrated credentials device-specific until explicitly consolidated. Limit workers to assigned zones and required credentials.

Start in one default zone. Introduce the shared scheduler in stages with one active worker owner per device and service. Phase 1 makes no changes to scheduling or credential delivery.

## Phase 3 execution boundary

Inventory stores worker registrations, network zones, groups, policy metadata, profile assignments, windows and approval records in PostgreSQL. Only administrators can open the configuration workspace or change settings. Members can inspect service status on a managed device. Credential payloads are encrypted separately with the existing application key. Activity records contain credential metadata, never the login payload.

Approval is per managed identity and service. At confirmation the server checks a digest of the displayed data and current decisions under the Inventory write lock. At dispatch the server recomputes membership, policy, worker eligibility and maintenance. Conflicting top priorities block the service. A device-specific policy can inherit a group login unless a service login or device default takes precedence. Credential rotation or changes to the approved settings require a fresh decision. The existing scheduler tick applies opted-in approvals in batches of 100.

Legacy keeps its single global schedule and existing encrypted target format. Status, requests and worker claims apply the same exclusions. Backups and Diagnostics use separate schedules and may share a live target. An enrolled backup target is excluded from independent schedules, including when paused. Only eligible credentials enter the worker plan. Inventory schedules require a successful poll before new jobs can be queued. The independent worker queue can finish already accepted jobs.

The existing collectors remain the executors. The local registration controls Inventory work in Default. Other registrations describe future zone assignments and cannot receive credentials. Phase 4 owns worker authentication for additional zones, the shared scheduler, session reuse and staged cutover.
