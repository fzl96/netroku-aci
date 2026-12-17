# Backup Configuration storage

Each run writes to **Worker volume → Subfolder → backup → run ID**. Under that folder, devices are organized by group (HO, DC, Branch or APIC) and site. The ZIP archives and failure workbook belong to the same run. The default root is the worker's results folder. PostgreSQL and the worker database can stay on the system disk.

## Windows laptop running the native worker

1. Connect an existing volume with a stable drive letter. This example uses D. Create a dedicated directory in PowerShell.

   ```powershell
   New-Item -ItemType Directory -Path 'D:\NetrokuBackups' -Force
   ```

2. Give the Windows account that runs Netroku access to read and write the directory. In **Environment Variables → User variables**, set `AUTOMATION_BACKUP_ROOTS` to `D:\NetrokuBackups`. To retain earlier volumes, list all their absolute paths separated by semicolons.
3. Let active jobs finish. Restart the worker from a fresh shell that has inherited the variable. See the [worker setup guide](../../docs/automation.md#deploy-once).
4. In **Netroku Automation → Backup Configuration → Settings → Backup storage**, choose the new path from **Worker volume**. An optional subfolder such as `network/archive` creates a subdirectory on that volume. Save settings.
5. Check the destination shown in the GUI. After the next run, open its result and verify the folder path and a device file.

## Docker Compose

1. Mount the disk on the host and create the directory. On Linux, once the disk is mounted at `/mnt/archive`, use the following command to create a directory writable by the worker.

   ```sh
   sudo install -d -o 10001 -g 10001 -m 0750 /mnt/archive/netroku
   ```

2. In the repository's .env file set `AUTOMATION_BACKUP_VOLUME=/mnt/archive/netroku`. With Docker Desktop on Windows, create the Windows folder as above and use `AUTOMATION_BACKUP_VOLUME=D:/NetrokuBackups`. Allow Docker Desktop access to that drive.
3. After active jobs finish, run `docker compose up -d --build automation` from the repository root. Include the same Compose overrides used at installation. The Compose configuration binds the host directory to `/backups` in the worker.
4. Select **/backups** in **Worker volume**, choose an optional subfolder and save. Check that the next run appears on the host volume.

## Retention and migration

Changing the destination affects future runs. History records each original worker path. Keep earlier roots mounted at the same paths and included in the worker settings for downloads and comparisons. When replacing the disk behind /backups, first pause jobs, copy the existing archive tree to the new volume and verify the copy before changing the mount. Keep the worker data volume and encryption key backed up separately.

The month filter uses the worker time zone. Week 1 covers days 1–7, week 2 covers 8–14, week 3 covers 15–21 and week 4 covers 22 through the last day. Expand Successful or Failed, then a group, to see each site's devices. A repeated site and hostname with different addresses gets distinct hostname@IP filenames. Identical CSV rows are counted once.
