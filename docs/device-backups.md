# Device backups

Open **Backups** in the shared navigation. This feature starts empty. It has its own Python process, PostgreSQL schema, device list and schedules. Automation → Backup Configuration and the external Python script keep their existing behavior. The [Linux archive importer](backup-import.md) runs only when explicitly invoked.

## Enable the collector

1. Use the repo's Bun runtime and PostgreSQL. The migration creates the `backups` schema and enables `pg_trgm`. The database role must be able to create the schema and extension. For separate migration and runtime roles, grant the runtime role access to that schema and permission to create the next monthly partition.
2. Keep the existing `ENCRYPTION_KEY` stable. Set `BACKUP_WORKER_TOKEN` and `BACKUP_QUEUE_KEY` in the deployment environment. Generate a different value for each with `openssl rand -hex 32`. Keep these values out of source control. The queue key must be 64 hex characters. Losing it makes pending uploads and cached plans unreadable.
3. With the existing Compose configuration, run `docker compose --profile backups up -d --build app backup-worker`. Compose runs the migration dependency. Use one backup worker for the installation. Its private volume is mounted at `/queue`. It needs access to the management network and the app. The worker token grants access to device credentials. Keep the internal API on a trusted network and use HTTPS across hosts.
4. Check **Backups → Administration → Operations** for the worker's last contact. Add one device under **Devices** and assign a group. Only link Inventory when the owner is clear. A stack uses one shared link.
5. Under **Schedules**, select the group and a matching platform profile. Save with automatic collection off. Use **Run now**, refresh History and verify the command outputs and downloaded original. Check Operations for sync issues.
6. Enable recurring collection explicitly. The reference time sets the phase of a repeating daily cycle. For example, 01:15 with a six-hour interval also runs at 07:15, 13:15 and 19:15 in the selected zone. Coordinate times with independent collectors to limit concurrent sessions.

For a host installation, run `bun run prisma:deploy` and the app with the same environment. Use the Python network dependencies from [requirements-network.txt](../automation/requirements-network.txt) and a system time zone database. Set `BACKUP_APP_URL`, `BACKUP_WORKER_TOKEN`, `BACKUP_QUEUE_KEY` and `BACKUP_DATA` (a private persistent directory) for `python automation/backup_worker.py`.

## Read and manage history

- To [link imported history to Inventory](backup-import.md#link-imported-history-to-inventory), use **Administration → Inventory Matching**. **Administration → Devices** manages live collection targets.
- **Devices** shows the latest attempt and configuration change times. Latest state can combine multiple captures. History preserves each profile version and collection time.
- Open a command and choose **Use as comparison base**. Open a second result on the same device and select **Normalized diff** or **Raw diff**. Profiles support extra literal line prefixes to ignore. Save a new version and select it on a schedule to use it.
- Search supports literal configuration text. Operational search requires an exact command and time interval. Use **Search next batch** to continue scanning.
- Retention changes apply to future results. The worker heartbeat drives cleanup and compliance sync. Expired sections are identified in partial CLI exports. Deleting a capture removes its history from Backups. Previously synchronized Inventory configurations remain subject to Inventory's separate lifecycle.
- The CLI artifact is assembled from the collected command strings in order. Its complete download must match the file digest computed by the worker. It is not a recording of the SSH session.
- All signed-in users can read and download unmasked CLI data, including credentials present in output. APIC binary downloads and management require an admin. Encrypted content uses Zstandard and AES-GCM, with original APIC archives stored without further compression. The trigram search text and the existing Inventory configuration are readable by database users with access to those tables. Protect database storage and restrict access.

## Operational limits

The worker caches the most recent plan encrypted and can collect while the app is unavailable. Use `docker compose stop backup-worker` to stop collection immediately, including during an outage. During a long collection, status and plan refresh can lag. On recovery, the worker retries pending uploads and catches the most recent missed schedule during the running process. It does not backfill downtime.

The transfer limit is 128 MiB per serialized device result, including JSON and base64 overhead. Larger uploads or conflicting receipts are quarantined locally. Check worker logs for the run ID and Operations for queue counts. Preserve the worker volume for investigation. There is no automated quarantine replay. Low free space pauses collection at the default 512 MiB reserve (`BACKUP_MIN_FREE_MB`). Compare limits are 5 million combined characters, 5,000 edits and a 1.5-second calculation budget.

The external script does not protect this feature's database history, schedules, links or audit records. Database disaster recovery and notifications are outside this release.

## Verification

- Run `python -m pytest -q automation/test_import_backups.py` to check local archive parsing. With the same disposable database setup described below, run `bun test tests/integration/archive-import.test.ts` separately. Set `IMPORT_PYTHON` to the interpreter with the import dependencies installed.
- Run `bun test tests/integration/backup-matching.test.ts` with the disposable database to check automatic, bulk and manual Inventory links.

- `bun test src/lib/backups/storage.test.ts src/proxy.test.ts src/lib/navigation-scope.test.ts`
- `python -m pytest -q automation/test_backup_worker.py` with pytest and the worker dependencies installed.
- For [the PostgreSQL integration suite](../tests/integration/backups.test.ts), use a disposable, migrated local database named `backups_test`. Set `BACKUP_TEST_DATABASE_URL` to its URL and run `bun test tests/integration/backups.test.ts` separately. The tests write simulated captures and leave test rows in that database.
