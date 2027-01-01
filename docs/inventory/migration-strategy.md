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
