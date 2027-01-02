# Migration and recovery

1. Take a tested PostgreSQL backup. Restore to an isolated instance first. Record asset and stack counts, placements, discovery relationships, compliance owners and backup links.
2. Deploy the additive migration and matching application together. Preserve physical IDs, backfill rack sites, assign asset numbers, and retain unplaced records. Do not create placeholder serials.
3. Open Inventory → Migration as an administrator. Review proposed standalone devices and stacks. Investigate address collisions, inconsistent sites and incomplete records. Apply only confirmed proposals. Repeat the scan after correcting records. An applied identity must never be duplicated on a retry.
4. Check history and both directions of each assignment. Verify existing device URLs, rack placement, discovery, compliance and backup navigation before enabling subsequent phases.
5. Later phases reconcile current collector relationships before cutover. Move one group at a time, validate telemetry and capture integrity and retain a way back to the previous worker. Never schedule both owners at once.

If validation fails, pause writes. A failed transaction rolls back as a unit. Keep the new schema and correct incomplete records through review. Before a version rollback, account for the extended lifecycle values and nullable serials that an old client cannot consume. For full recovery restore the tested snapshot in isolation, reconcile intervening writes and switch only after validation. Do not drop historical tables or truncate backups.

## Phase 1 deployment

For the repository's Compose deployment, rebuild the `migrate` and `app` services together. The app waits for a successful migration. No new environment variables are required. Schedule a maintenance window for the schema change because assigning numbers and backfilling locations takes a lock on the device table. The migration does not scan the backup archive.

The preview groups existing stacks and checks member numbering, serials, addresses, current assignments, lifecycle and site consistency. Active devices with one usable, unclaimed address and no conflicting evidence are proposed. Equipment with no source, stack or IP remains physical only. Review conflicts in the existing Device Directory or register a managed device explicitly. If another operator changes the proposed data, refresh and review the new preview before applying.

For integration tests use a disposable local PostgreSQL database named `inventory_test`, apply all migrations, and set `INVENTORY_TEST_DATABASE_URL` to that database. Run `bun test tests/integration/inventory-foundation.test.ts`. Run discovery and Legacy configuration tests in separate Bun processes to isolate their mocks. The backup tests use a separate local `backups_test` database with `BACKUP_TEST_DATABASE_URL`.

## Phase 2 deployment

Rebuild the Compose **migrate** and **app** services together. The migration adds tables, views and triggers in PostgreSQL. It does not copy backup payloads or start any collection jobs. No new environment variables are required. The app needs its existing backup keys to read encrypted live configurations and permission to create temporary tables for historical review.

Rehearse on an isolated restore first. Compare device, stack, source, configuration and capture counts before and after deploying. Apply the Phase 1 proposals before reviewing collection links. Follow the [operator guide](README.md#reconcile-existing-devices). Check a standalone device, a stack, an unmapped target and an archive older than the first identity period. Compare a sample of serials and timestamps against the original records. Check the live configuration source, the report and both directions of each link.

Historical review reads capture metadata and uses a transaction-local snapshot for the write. It can use temporary disk and hold the Inventory write lock during a large batch. Prefer a quiet period and use bounded dates for a large archive. A stale preview or failed transaction leaves the selected batch unapplied. Refresh and inspect the queue before retrying. A completed batch disappears from the queue. Do not backdate an identity period to make an old archive match.

If verification fails, stop approving changes and preserve the activity log. An administrator can unlink a collection link or cancel a pending replacement. Unlinking does not undo completed merges, replacements or historical assignments. Restore the tested snapshot separately and reconcile intervening changes before switching databases if a committed migration needs to be reversed. Keep the matching application and database version together.

Use the disposable database setup above for `bun test tests/integration/inventory-reconciliation.test.ts`. The suite checks administrator access, stale previews, shared operational targets, date-only and timed captures, manual date selection, compliance eligibility, replacement boundaries, merge conflicts and redirects.

## Phase 3 deployment

Rehearse on an isolated restore. Save the current application and worker versions, the database snapshot, encryption keys and worker queue. Apply the additive migration before replacing the application. With Compose, rebuild **migrate**, **app** and **backup-worker**. Keep **scheduler** and **legacy-worker** running with their current configuration. No new environment variables are required. Keep the existing `ENCRYPTION_KEY`, Backup keys and queue key unchanged.

The schema seeds the existing collectors in Default. It leaves current credentials, schedules, target links and capture data in place. Verify independent collection first. Use the [enrollment guide](README.md#enroll-a-managed-device) for one router before approving a group. Verify Legacy's count and a worker claim, then a scheduled backup. Check that a service-specific hold excludes the device from the next applicable plan while the other service continues.

If a cohort needs to revert, turn off automatic enrollment, pause its services and let queued jobs finish. Disable the original backup schedules before releasing the final enrollment. Verify the independent targets and their credentials before restarting collection. For a full application rollback, stop dispatch and workers first. Previous versions cannot enforce Inventory holds. Restore the paired snapshot and versions in isolation, reconcile intervening history and queued work, and resume with one owner per service.

Run `bun test tests/integration/inventory-collection.test.ts` with the disposable local database described above. It exercises real claims and plans using test logins. Run `python -m pytest automation/test_backup_worker.py` in the automation environment to check offline queue behavior.
