# Import Linux backup history

Run [the importer](../automation/import_backups.py) on the Linux server that can read the original archive. Netroku does not mount the archive. Keep the standalone collector and existing Automation schedules unchanged. The import API works without enabling the new live backup worker.

## Start with one day

Use Python 3.11 or later. Copy the script and its [requirements](../automation/requirements-import.txt) together into a working directory outside the archive. The examples below assume you are in that working directory. Replace the archive root with the actual parent of the dated folders.

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-import.txt
root=/path/to/results/backup
.venv/bin/python import_backups.py scan "$root"
.venv/bin/python import_backups.py import "$root" --date 2026-07-27 --dry-run
```

Both commands are local and read-only. Compare the file count to the expected scope. The scanner visits regular files directly under `YYYY-MM-DD_BACKUP-CONFIG/<site>/`. It skips symbolic links, deeper directories and unrelated folders. A dry run parses each matching file and verifies lossless reconstruction in memory. Unsupported files produce a nonzero exit status and a path on standard error. The summary distinguishes historical failure records (`failure`) from files that could not be processed (`failed`).

### Exclude site directories

Use `--exclude-site` once per directory to skip it under each selected date. Names are exact and case-sensitive. For example, `BRANCH` and `BSI_BRANCH` are separate directories.

```bash
.venv/bin/python import_backups.py scan "$root" --exclude-site BRANCH
.venv/bin/python import_backups.py import "$root" --date 2026-12-26 --exclude-site BRANCH --exclude-site BSI_BRANCH --dry-run
```

Keep the flags when removing `--dry-run` and on every new incremental import. Excluded files do not count toward the total. An import saves its exclusions in the checkpoint for `resume` and `verify` without a root. Those commands also accept additional exclusions. Excluding a site leaves any previously imported history intact.

## Connect the importer

1. Deploy the updated app and migrations using the existing deployment procedure. Keep the application's encryption key unchanged. Set a new `BACKUP_IMPORT_TOKEN` on the app, for example a value generated with `openssl rand -hex 32`. Use a distinct secret from `BACKUP_WORKER_TOKEN`. An unset import token disables the endpoint.
2. Set the same import token on the Linux server using a protected environment file or secret store. Keep the token out of command arguments, shell history and logs. Set `BACKUP_IMPORT_URL` to the HTTPS origin of Netroku without an API path. Use `REQUESTS_CA_BUNDLE` for a private CA if needed. Only local loopback tests support plain HTTP.
3. Allow authenticated POST requests to `/api/internal/backups/import/*` from the importer. The server accepts file batches up to 96 MiB encoded and 64 MiB of command or snapshot payload. Check upstream proxy limits and timeouts. No database credentials are needed on the Linux server.

**Access changes when you import.** Signed-in members can read, search and download unmasked CLI history. Only admins can download APIC snapshots or see migration progress. Historical files are exempt from automatic retention, and importing does not update Inventory compliance.

```bash
export BACKUP_IMPORT_URL=https://netroku.example.com
# BACKUP_IMPORT_TOKEN is already set in the process environment.
.venv/bin/python import_backups.py import "$root" --date 2026-07-27 --site DCI
.venv/bin/python import_backups.py verify
```

Open **Backups → Administration → Migration**. Check counts, compression, duplicates, throughput, estimated time and device conflicts. The view refreshes every ten seconds. A stale last update can indicate an interrupted process. Verification reads matching files again and checks the decrypted, reconstructed server copies against the original bytes. It reports missing, deleted or changed records as unverified. It does not check source files that no longer exist. Inspect a downloaded file and check database growth before the full run.

## Link imported history to Inventory

As an administrator, open **Backups → Administration → Inventory Matching**. The first scan runs when the tab opens. **Scan for matches** refreshes the preview without changing any links. Each row represents an imported device across all its capture dates.

1. Check **Ready to link**. A case-insensitive hostname and a management IP must match the same Inventory record. The match must point to one owner. A stack member or the stack's observed hostname and IP can identify the parent stack.
2. Choose **Link all confirmed matches** to link every ready row across all pages, including rows hidden by filters. If matches changed since the preview, scan again. Existing links are preserved.
3. For **Needs review**, compare the proposed owners. A single matching field, multiple possible owners, conflicting stack records or overlapping archive identities require manual review. For **Unmatched**, search Inventory by device name, IP or serial. Select a device or stack and choose **Save link**.
4. Open the device in Inventory and choose **Backups** to see linked history. Use **Linked → Edit link** to correct or remove a link. Unlinking leaves the backups intact. A subsequent bulk confirmation can link an eligible device again.

Newly imported device identities link automatically under the same rules as the ready list. Later captures of an existing identity preserve manual changes, including an unlink. If Inventory was populated after the import, scan and confirm the existing records here. There is no need to import the files again. Linking does not start live collection, update compliance, or change retention.

## Full and incremental imports

```bash
.venv/bin/python import_backups.py import "$root" --workers 8 --mbps 50
.venv/bin/python import_backups.py verify
```

The worker count controls parallel file parsing. Uploads are batched by day, site and file type. The optional average rate limit paces requests in megabits per second. Use `--mbps 0` for unlimited throughput. Individual files may contain up to 1,000 command sections and 64 MiB of source bytes. Larger files are reported for review.

- **Resume** with `.venv/bin/python import_backups.py resume`. This rescans the last import scope and skips files whose metadata still matches an acknowledged checkpoint. Specify the worker and rate options again if needed. A new dashboard row represents each invocation.
- **Incremental collection** uses the same full import command after the standalone script finishes. It finds new and changed files without logging in to any device. Run one importer per checkpoint. Keep the same Linux account, root, server URL and source identifier. No cron job is installed automatically.
- **Checkpoints** default to `~/.local/state/netroku-import/state.sqlite`. Use `--state` for a different location outside the archive and pass it on subsequent commands. The checkpoint stores paths, file signatures and scope. A file lock prevents overlapping runs. Use distinct `--source` names and state files for different archives. The default source is `linux`.
- **Retries** check for a server receipt keyed by source, relative path and original SHA-256. Loss of the checkpoint cannot duplicate an acknowledged file. Changed bytes at the same path create another capture. Existing matching command outputs are reused. Deleting a capture in Netroku leaves the receipt in place. A later sync cannot restore it accidentally.
- **Dates** use file modification time only when its Asia/Jakarta calendar day matches the folder. Otherwise the UI shows the folder date alone. The database uses Jakarta midnight for sorting these records.
- **Identity** uses the archive source, site, hostname and host IP. Overlapping names or addresses at a site are flagged and kept separate. The importer creates no SSH credentials or schedules. Standard APIC filenames use the prefix before `-ce2_DailyAutoBackup-` as the device name.
- **Storage** counts in the dashboard cover command and snapshot content. Budget separately for indexes, searchable text, metadata, database logs and free disk space. Preserve the original archive independently.
