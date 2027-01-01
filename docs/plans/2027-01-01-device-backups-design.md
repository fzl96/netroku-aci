# Netroku device backups

Design for a new **Backups** feature. This document records the agreed behavior and proposes a schema and API for implementation. No deployment or data migration is part of this design step.

## Scope and ownership

Start with **empty history**. Each new collection records one device snapshot with ordered, independently readable command results. PostgreSQL holds the durable history. A user can find a device, inspect one command, compare two captures and download the complete CLI file while its sections are retained.

Three collection paths can coexist.

| Path                                       | Behavior                                                                                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Existing standalone Python script          | Continues independently on its existing infrastructure. Its files stay on the other server.                                                            |
| Existing Automation → Backup Configuration | Leave the interface, permissions, schedules, command files, worker behavior, SQLite records, files and downloads unchanged.                            |
| New Backups feature                        | Reuse Python device collection routines through a separate entry point. Give it its own schedules, job state, upload queue, API and PostgreSQL tables. |

Do not import, monitor, move, delete or apply retention to the approximately 132 GB archive, the sample directory or existing Automation results. Do not start new schedules automatically. An admin explicitly enables collection for selected groups. Independent schedules can contact the same devices, so show their planned times and make concurrency configurable.

Notifications, historical import and PostgreSQL disaster recovery are deferred. The independent script continues to provide its own files. It cannot recover Netroku's schedules, links, access logs or database history. Loss of the database or encryption keys can therefore cause permanent loss of Netroku data.

## Reading backups

Provide a dedicated Backups navigation entry, separate from Automation. Link explicitly associated devices and stacks from Inventory.

- **Overview** shows latest attempts, last successful configurations, failed devices and devices with configuration changes.
- **Latest state** shows the latest successful result per command, each with its own collection time and source run. Show newer failures or expired data explicitly. Never present a combination of runs as an original file.
- **History** shows each actual run, its selected profile version, device outcomes and ordered command results. A configuration-only run contains only that profile's commands.
- **Compare** supports two captures of one command and running versus startup configuration. Show a change timeline, last successful backup, last meaningful change and lines added or removed. Offer the raw diff alongside the normalized comparison.
- **Search** defaults to the latest configurations, with a historical mode and device, site, time and command filters. Searching operational output requires a command and finite date range. A match links to its exact capture.
- **Administration** covers groups, inventory links, approved commands, profiles, schedules, retention, manual runs, queue health, storage usage, deletion and audit history.

### Access

| Action                                                          | Member | Admin |
| --------------------------------------------------------------- | ------ | ----- |
| Browse new backup history and status, including APIC metadata   | Yes    | Yes   |
| View, compare and search unmasked CLI output                    | Yes    | Yes   |
| Download original CLI files and clearly labeled partial exports | Yes    | Yes   |
| Download APIC binary snapshots                                  | No     | Yes   |
| Run jobs, manage settings, delete data or inspect audit logs    | No     | Yes   |

Enforce permissions on the server for each request, including downloads. Only the new Backups routes grant these member permissions. Keep the existing Automation API admin-only. Expose no public content-by-hash route.

**Every signed-in member can see secrets present in CLI output.** Audit reads, searches, comparisons, downloads, administrative changes and denied actions with actor, action, target, time and outcome. Keep raw output, search terms, credentials and decrypted payloads out of logs. Serve sensitive responses with private, no-store caching and render command text as inert text.

## Collection and retention

| Category       | Example                    | Initial cadence | Retention  |
| -------------- | -------------------------- | --------------- | ---------- |
| Configuration  | `show run`, `show start`   | Every 6 hours   | Indefinite |
| Inventory      | `show version`, `show inv` | Daily           | Indefinite |
| Network state  | ARP, routes, MAC tables    | Daily           | 180 days   |
| Diagnostics    | Interfaces, CPU, memory    | Daily           | 90 days    |
| Logs           | `show logg`                | Daily           | 30 days    |
| APIC snapshots | Original binary archive    | Admin-selected  | Indefinite |

These are editable defaults for new schedules. Admins assign versioned profiles to groups and platforms, set the time zone, order commands, and configure timeouts, retries and concurrency without restarting Netroku. Use an approved read-only collection catalog with platform-specific session setup. Keep application keys and database credentials outside the UI.

Freeze the profile version, command spelling, order, group membership and original device labels for each run. Identify occurrences durably so retries of a scheduled run reuse its identity. Store timestamps in UTC. An unreachable device still gets an attempt record.

| Level   | Outcomes                                       |
| ------- | ---------------------------------------------- |
| Run     | Running, success, partial, failed              |
| Device  | Success, partial, failed, unreachable          |
| Command | Success, unsupported, timeout, failed, skipped |

Keep usable output even when another command fails. Unsupported commands have their own status. A device with successful requested work and a required failure is partial. A device with no usable result cannot be successful. A mixed run is partial. Only successful validated results advance the latest successful value. Expiration is a separate availability state that preserves the collection outcome.

## Proposed PostgreSQL model

| Record                                                                           | Important fields and invariants                                                                                                                                                       |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BackupDevice`                                                                   | Stable ID, platform, current labels and optional explicit link to one standalone device or one stack. Unlink on inventory deletion and retain history. IP and hostname can change.    |
| `BackupGroup`, `BackupGroupMember`                                               | Many-to-many group assignment. Keep credential references separate from historical labels.                                                                                            |
| `BackupCommand`, `CommandProfile`, `CommandProfileVersion`, `CommandProfileItem` | Command identity, category, platform, approved command text, immutable version and ordinal. A repeated command has a distinct ordinal.                                                |
| `BackupSchedule`, `BackupRetentionPolicy`                                        | Group, profile, cadence, zone, enabled flag, execution limits and configurable category lifetimes.                                                                                    |
| `BackupRun`                                                                      | Unique source and occurrence ID, optional schedule, pinned profile version, expected devices, start, finish and outcome.                                                              |
| `DeviceBackup`                                                                   | Unique run and backup device pair, capture time, identity snapshot, outcome, artifact type, complete-file digest and reconstruction metadata.                                         |
| `BackupCommandResult`                                                            | Capture time, device backup, device, command, ordinal, status, nullable content reference, normalized digest, comparison rule version, expiry and removal time.                       |
| `BackupContent`                                                                  | Globally unique SHA-256 of exact plaintext bytes, original length, codec, key version, nonce, authentication tag and ciphertext in `bytea`. Shared by CLI results and APIC artifacts. |
| `BackupSearchDocument`                                                           | Searchable configuration text per distinct retained configuration content, joined to authorized results for device and time context.                                                  |
| `BackupUploadReceipt`                                                            | Persistent unique upload key, payload digest and acknowledgment for safe replay.                                                                                                      |
| `BackupAccessLog`                                                                | Actor, action, resource identifiers, timestamp and outcome.                                                                                                                           |

Partition command results monthly by capture time. Include that time in partitioned keys and enforce one result per capture and ordinal. Keep global ingestion receipt uniqueness outside the partitions. Index results by device, command and descending capture time, plus capture and ordinal for reconstruction. Index active expirations and content references. Keep content unpartitioned for global deduplication. Revisit partitioning device attempts and audit logs after measuring volume.

### Content, comparison and search

1. Preserve exact bytes at acquisition. Compute SHA-256 before compression. Reuse content only for byte-identical captures. A timestamp-only change can create new raw content even when the normalized comparison is unchanged.
2. Compress new content with Zstandard and encrypt it with AES-256-GCM using a maintained library, a fresh nonce for each encryption and a versioned key held outside PostgreSQL. Preserve APIC archive bytes without recompressing them. Verify authenticated decryption and the original digest on reconstruction.
3. For configuration comparisons, exclude known volatile headers using versioned platform rules. Compare successive valid results for the same device and command in capture order. The first capture is a baseline. Compare both sides under the same rules. Late arrivals must also update the next comparison if changes are cached.
4. Use PostgreSQL `pg_trgm` for literal substring searches over running and startup configuration text. Scope other searches before decrypting and scanning retained output in bounded batches. Paginate matches and disclose any scan limit.

**Encryption boundary.** The proposed unmasked text index and the existing `InventoryConfig.rawConfig` contain readable configuration data. Encrypting `BackupContent` alone leaves those copies accessible to database readers. Protect database storage and restrict database access accordingly. Include search documents, indexes, receipts and metadata in capacity estimates.

### Downloads and expiry

Capture header bytes, command labels, delimiters, original ordering, line endings and final newline alongside the output references. Preserve sensitive framing under encryption. Reassemble a complete CLI file and verify its digest against the original before offering it as an original download. A failed integrity check must surface as an error. Keep APIC binaries as separate, admin-only artifacts.

Apply expiry per result using collection time. Mark expired sections in history, remove their references and offer a labeled partial export listing omitted sections. Remove search documents when their last eligible configuration reference disappears. Delete content only after checking all remaining references, including APIC, in a transaction protected against concurrent reuse. Never drop a mixed-retention partition solely because it is old.

## Proposed API and delivery protocol

Use a dedicated service identity for Python uploads. Keep PostgreSQL credentials in the application. Each request carries a schema version and stable run identifier. Browser sessions cannot use the worker endpoints.

| Route                                                                                 | Contract                                                                                                                                                                  |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/internal/backups/plan`                                                      | Return the authorized worker's enabled schedules, target references, versioned profiles and execution limits. Cache the last usable plan encrypted for temporary outages. |
| `PUT /api/internal/backups/runs/{run}`                                                | Register a scheduled or manual occurrence, pinned plan version, source, collection start and expected targets.                                                            |
| `PUT /api/internal/backups/runs/{run}/devices/{device}/batches/{batch}`               | Upload an ordered manifest and bounded binary parts with timestamps, command ordinals, statuses, lengths and digests. Split large artifacts across numbered parts.        |
| `POST /api/internal/backups/runs/{run}/devices/{device}/complete`                     | Verify the manifest and all parts, commit the device result and receipt, then acknowledge. Report missing parts for retry.                                                |
| `POST /api/internal/backups/runs/{run}/complete`                                      | Account for all expected targets, including unreachable devices, and derive the run outcome.                                                                              |
| `GET /api/backups/devices/{device}/latest`, `GET /api/backups/runs`                   | Provide the per-command view and paginated execution history separately.                                                                                                  |
| `GET /api/backups/captures/{capture}`, `GET /api/backups/captures/{capture}/download` | Return ordered results or the selected authorized artifact. Identify partial exports explicitly.                                                                          |
| `POST /api/backups/search`, `POST /api/backups/compare`                               | Accept scoped search terms and cursors or specific result identifiers. Keep sensitive search terms out of URLs.                                                           |
| `/api/backups/admin/*`                                                                | Restrict all management, manual collection, deletion, storage diagnostics and audit operations to admins.                                                                 |

Persist pending work in an encrypted, restart-safe worker queue. Keep collecting from the last valid plan during a backend outage while capacity permits. Show queue size, oldest pending upload and remaining space when connected. Pause new work if the queue fills and surface the condition locally. Never silently evict unacknowledged results.

Use a stable source, run, device and batch key. First durable acceptance returns 201, identical replay returns 200 and different bytes under the same key return 409. Retry transient errors with bounded backoff. Quarantine conflicting or invalid submissions for admin review. Keep local data until the device commit is acknowledged. Prevent retries from recreating expired or deleted history. Incomplete transfers remain outside successful history.

## Inventory compliance

Keep [the current compliance contract](../inventory-compliance.md) and its latest-only `InventoryConfig` row. A validated newer running configuration from a linked backup device should update that row. Use the explicit standalone or whole-stack owner, supported platform, capture time and serial checks. Never infer ownership from a reused address or hostname.

Follow the conflict and ordering rules in [the existing configuration ingestion code](../../src/lib/legacy-ingest/config.ts). Reject inconsistent same-time values, ignore older values and accept identical replays. Preserve a successful backup even if compliance synchronization fails. Track synchronization separately, retry transient errors and surface unresolved links or conflicts to admins. The existing compliance interface continues returning selected results only.

## Implementation and acceptance

1. **Storage and ingestion.** Add schema, partitions, receipts and encrypted content. Test simultaneous identical uploads, conflicting replays, out-of-order arrival, missing parts, key rotation and integrity failure.
2. **Collection and scheduling.** Add the independent worker entry point, profiles, group scheduling and encrypted queue. Test failed commands, unreachable devices, worker restarts, backend downtime and full queues. Verify a new installation has zero captures and no enabled schedules.
3. **Reading and permissions.** Build latest state, history, comparisons, search and downloads. Verify original bytes including repeated commands, blank output and mixed line endings. Test direct API access for signed-out users, members, admins and worker credentials. Confirm APIC binaries stay admin-only and Automation access is unchanged.
4. **Lifecycle and compliance.** Test shared-content expiry, partial exports, deleted inventory links, stale uploads, same-time conflicts and valid stack updates. Verify deletion removes obsolete search matches without damaging other devices' history.
5. **Capacity and isolation.** Benchmark Zstandard, deduplication, storage growth and search on representative captures. Check device collection load before enabling schedules. Confirm the existing [Automation feature](../automation.md), standalone script and remote archive remain untouched.

The example directory contained 337 CLI captures with 98 sections each and 87 failure records. Its approximately 629 MB of text compressed to about 64 MB in a per-section zlib trial. That sample measures neither Zstandard performance nor repetition across days. Measure actual PostgreSQL growth after enabling collection before projecting capacity.
