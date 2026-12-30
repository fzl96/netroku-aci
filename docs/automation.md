# Netroku Automation

## Deploy once

The web app authenticates administrators and proxies requests to a private Python service. The worker includes the collector code and Cisco IOS/NX-OS TextFSM templates adapted from `adv-netroku-cli` revision `cfbf837`. It needs no sibling checkout, interactive terminal, CLI installation or systemd timer. The existing APIC scheduler and Legacy ingestion operate independently.

1. Configure the existing app and PostgreSQL as described in the [README](../README.md). Set a stable, random 64-hex-character `ENCRYPTION_KEY` on the app and worker. Back up this key separately. Both processes derive their private service authentication key from it. Changing it makes saved inventories and existing APIC schedules unreadable.
2. With the application already configured for Compose, run `docker compose up -d --build`. The app connects to `http://automation:8091` over the internal network. The worker publishes no host port. Give it access to the intended management network and Webex if used. Run **one worker service instance** per data volume. If migrating from CLI timers, retire duplicate schedules before enabling GUI schedules.
3. Open **Feature scope → Netroku Automation** as an admin. Members cannot view files or settings. Start with **Manual only** and a small test inventory. Save, then choose the run button for your feature. Select a run to see its status, group counts, Webex delivery and files. Each admin sees the same saved settings for each feature.
4. Use **Settings** to update a group, remove its inventory, change the number of parallel workers (1–100), or schedule collection. Leave file inputs empty to retain existing rows. A schedule needs at least one inventory.

When running Next.js on the host, use the included local Compose override. It binds the database and worker to loopback.

```sh
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build db automation
```

On the host use `AUTOMATION_URL=http://127.0.0.1:8091`. Keep the worker private. Alternatively, use Python 3.13 directly from the repository root with the app variables in the environment (a root `.env` is not loaded by Python automatically).

```sh
cd automation
python -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python service.py
```

On Windows activate with `.venv\Scripts\Activate.ps1` in PowerShell. Run the worker continuously, including when the browser is closed. The native worker listens on loopback and uses `automation/data` by default. Set `AUTOMATION_DATA` to an absolute private directory to override it.

## Inventory formats

These files are used by backups and health checks. Branch Audit, Branches & HO, Cutover, Security Advisories and WLC Checklist need no file. See [Device accounts and addresses](#device-accounts-and-addresses). Download a template from the feature. UTF-8 CSVs can be headerless or use exactly the template columns, with semicolons or commas. Use CSV quoting for embedded separators. The combined JSON request must fit within 8 MiB. Validation messages identify the group and line without echoing the row.

| Feature or group             | Fields in order                                              |
| ---------------------------- | ------------------------------------------------------------ |
| Backup DC, HO, Branch        | `site;hostname;description;device_type;ip;username;password` |
| Backup APIC                  | `site;device;ip;username;password`                           |
| Shared ACI and Legacy health | `hostname;ip;device_type;username;password`                  |

The backup description can be empty. The worker converts historical `HO/` prefixes to `HO_`. Names must be safe directory and sheet names. Backup imports use full names, count identical rows once and append @IP to distinguish different addresses for a repeated name.

## Shared Health Check CSV

1. Open **Netroku Automation → Health Check** and download the CSV template. The first upload can contain both platforms or just one.
2. Include one row per device. As in the CLI, any device type containing `apic` (case insensitive) goes to ACI, including `cisco_apic`. Other types, such as `cisco_ios` and `cisco_nxos`, go to Legacy. Keep hostnames distinct within the first 31 characters on each platform.
3. Set **ACI workers** and **Legacy workers** independently (1–100). Initial schedule and Webex options apply to both platforms in the first upload. Choose **Manual only** to start runs yourself.
4. Select the **ACI** or **Legacy** tab to see its reports, comparisons and history. **Run both** queues both platforms when both have devices. The worker runs the two jobs sequentially. You can also run just the selected platform.
5. For later edits, select a tab and choose **Settings**. Both worker limits are editable together. Schedule and Webex changes apply to the selected platform. A mixed CSV replaces both inventories. For a single-platform file, use that platform’s tab. Blank file inputs keep existing devices. Invalid rows or a busy target cancel the entire import. A second platform added later begins in manual mode.

## Results and comparisons

ACI workers limit parallel sites for both snapshot collection and health reporting. **Snapshots saved** counts sites available for comparison. Incomplete snapshots produce a warning and cannot become a comparison baseline. A run with health results but incomplete snapshots is marked partial.

- **Backup Configuration** writes a timestamp and unique ID for each run, then separate DC, HO, Branch and APIC directories. Command lists live in `automation/commands.txt` and `branch_commands.txt`. The worker records command warnings and treats unavailable running configs as failures. It downloads the latest existing APIC DailyAutoBackup snapshot. ZIPs group DC/HO/APIC separately from branches. Failed targets appear in `failed-hosts.xlsx`. Filter by site or device, select a text file and choose **Compare**. The previous matching path is preselected when available. You can change the reference run and file independently, including two files in the same run. Unified diffs support up to 8 MiB per file. Download archives to open them.
- **Run history** groups backups, health checks and PM project runs by month, then by days 1–7, 8–14, 15–21 and 22 through the end of the month.
- **Health checks** have separate reports, metrics and compressed snapshots. A successful collection can contain device faults. Review the dashboard and individual sheets. Complete runs compare to the last fully successful collection of the same platform. Partial and failed collections do not replace that baseline.
- The workbook viewer supports sheet selection, text search and pages of 100 rows. Downloads preserve the original Excel layout.

## Device accounts and addresses

Branch Audit, Branches & HO, Cutover, Security Advisories and WLC Checklist share one set of accounts. Open **Accounts** on any of them once and enter:

- **Primary** and **Secondary** device logins. The worker tries SSH with the primary account, SSH with the secondary, then Telnet with each. Telnet sends passwords unencrypted and can be turned off. The report shows the login that worked.
- **Wireless**, an optional separate login for wireless controllers.
- **Finding devices**, the last octets branch switches use. Leave it blank to use CDP only.
- **Catalyst Center** address and login, optional.

Then type or paste IP addresses into the feature, separated by spaces, commas or lines. A line with one address can include a name, such as `192.0.2.1 East`. You can also choose **Catalyst Center**, read its device list and select devices by type, site or name. The list is kept for scheduled runs. At most 2,000 addresses fit in one list.

Passwords are encrypted and never shown again. Changing a username or the Catalyst Center address requires its password again. The worker only reads the device list from Catalyst Center and does not verify its certificate, which is normally self-signed. Addresses from an inventory uploaded to an earlier version are kept. Its logins are not, so enter the accounts once.

## Branch Audit

1. Open **Netroku Automation → Branch Audit** and enter router or switch addresses. Choose **Find switches from routers** to include the switches behind each router.
2. Choose **Run now** or set a schedule. The worker signs in to each device directly, runs a fixed list of `show` commands and follows each one with `show clock`. It never enters configuration mode.
3. Open `branch-audit.xlsx` in the results. **Summary** has one row per device. **BGP neighbors** appears when a device has neighbors.

| Area    | Reported                                                     | Listed as a finding                                                            |
| ------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Access  | Unreachable, authentication failed or OK                     | Counted as failed                                                              |
| Version | Release, running image and boot variable                     | Boot variable unset or different from the running image                        |
| AAA     | Servers used by login                                        | Login does not use an AAA server                                               |
| NTP     | State, source, stratum, reach, offset and configured servers | Not synchronized, following its own clock, or timestamps not in local time     |
| SNMP    | Number of RO and RW communities                              | Write access or no ACL                                                         |
| BGP     | State, prefixes, route maps, community lists and description | Neighbor not established, other route maps, or an expected prefix not received |

A rejected or unrecognized command is reported as **Not readable**. A switch that rejects the BGP command is not listed as a finding. Community strings, AAA keys and raw output are not saved. NTP and TACACS compliance against expected servers remains under **Inventory → Compliance**. Results are not sent to Webex.

Set your own standard under **Settings → Options**: AAA servers, NTP servers, SNMP communities, BGP prefixes, route maps, the number of community lists, and the address a VLAN must end with. The VLAN, route map and community list checks are filled in. Each blank field skips its check. SNMP communities are stored encrypted and never shown again. The **Changes** sheet lists what differs from the previous audit of the same device.

## Branches & HO

Enter branch routers under **Routers** and head-office devices under **Head office**. For each router the worker reads its inventory, CDP neighbors and ARP table, then signs in to the switches it finds. `branches.xlsx` lists the model, serial number and access result for every device. A device seen in an earlier run but not in this one stays in the list as **Not found**. Only `show` commands run.

## Cutover

Cutover moves a branch between SD-WAN and its router by shutting or enabling interfaces. **Administrators can start changes by default.** To allow checks only, set `AUTOMATION_CUTOVER=off` for the worker and restart it.

1. Review **Branch rules**: the user VLANs, the handoff VLAN, protected VLANs, and the words or MAC prefixes that identify the SD-WAN trunk. They are filled in and can be changed. Then enter the branch router addresses.
2. Choose **Check**. It finds the switches, reads each device and shows the current position and the exact steps for both directions. A branch is blocked when the trunk cannot be identified. A found switch that cannot be read is skipped and noted.
3. Choose a direction, select branches, confirm the review and type the phrase shown. Checked branches stay in the list until they are removed, so a branch can be moved back without a new check.
4. **Stop** ends a cutover before the next device. The branch is then marked for a new check.

| Direction          | Steps                                                                                            | Saved on the device |
| ------------------ | ------------------------------------------------------------------------------------------------ | ------------------- |
| Rollback to router | Enable user VLANs and other VLANs with clients, then shut the SD-WAN trunk                       | No                  |
| Rollout to SD-WAN  | Enable the trunk, wait for its link, then shut user VLANs and any VLAN the last rollback enabled | Yes                 |

**Switches.** The check looks for switches on the router's /24 through CDP and, for the last octets set under **Accounts → Finding devices**, the ARP table. If both show nothing, it tries port 22 on that range. Read the notes before a cutover, because a skipped switch may still hold the trunk.

**Other VLANs.** A rollback also enables a shut router VLAN when more clients than **Clients that keep a VLAN on** use it, counted from MAC addresses on access ports now or in the last 30 days. The plan shows the count. The next rollout shuts only the VLANs that the rollback enabled. Leave the field blank to change user VLANs only.

Every device in a branch is read again before the first change. The branch is left unchanged if anything differs from the check. A failed step stops that branch, and earlier steps are not undone, so review its result before continuing. Protected and handoff VLANs and the management interface are never changed. The run records who requested it. Cutover cannot be scheduled.

## Security Advisories

The worker reads each device and compares its software version with Cisco's public advisory list. No Cisco account or API key is needed. An index of the list comes with the worker (`automation/advisory_feed.json.gz`), and each run adds what Cisco published since. This needs outbound HTTPS to `sec.cloudapps.cisco.com`. Without it, the run uses the saved list and gives its date as a warning. Nothing about a device is sent.

On IOS and IOS XE, each advisory for the version is then compared with the running configuration and a few `show` commands. The output stays in memory and is not saved. **Findings** gives a result and a reason for every device and advisory:

| Result              | Meaning                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| Affected            | Every condition in the advisory was found on the device                                          |
| Check manually      | A condition cannot be proven, or the advisory has no rule yet                                    |
| Not affected        | A required condition is absent, or the advisory covers other models                              |
| Matches the version | The configuration was not compared, for example on NX-OS or when it could not be read completely |

The rules are in `automation/advisory_rules.py`. **Critical**, **High** and **Medium** count affected advisories, or every advisory for the version when the configuration was not compared. **New** marks advisories added since the last check of that version.

| Status    | Meaning                                                                   |
| --------- | ------------------------------------------------------------------------- |
| Upgrade   | At least one Critical or High advisory affects the device                 |
| Attention | Something needs a manual check, or Cisco's list does not know the version |
| OK        | No advisory affects the device                                            |
| No data   | The device could not be read                                              |

**Recommended** and **Upgrade through** come from `automation/advisory_upgrades.py`, copied by hand from the Cisco pages linked in **Source** on 18 December 2026. Review them regularly, and read the release notes before an upgrade.

## WLC Checklist

The worker opens the web page of each wireless controller in headless Chromium and builds a Word document with five screenshots per controller: dashboard, clients, AP join statistics, map server and redundancy. Each image carries its capture time. The client image also shows a real ping from the worker to one client in the list. A page that cannot be captured is stated in the document.

`wlc-checklist.xlsx` summarizes access points, clients, redundancy, clients without a working address and excluded clients. These come from `show` commands, and from the client page on AireOS.

The account must be able to sign in to both the web page and the command line. The worker needs HTTPS and SSH to each controller and does not verify the controller's certificate, which is normally self-signed. It opens monitoring pages only and presses nothing except login and **OK** or **Close** on notices. Chromium adds several hundred megabytes to the worker image. Set a daily schedule under **Settings**.

## Warehouse Stock

**Inventory → Warehouse Stock** works on a stock list kept in a Google Sheet behind an Apps Script web app. It needs no environment variable. An administrator pastes the web app URL on the page once. Netroku creates a random token, pairs it with the source and stores both, with the token encrypted by `ENCRYPTION_KEY`. The app needs outbound HTTPS to `script.google.com` and `script.googleusercontent.com`.

Every signed-in user can search, filter and export the stock and read its history. Administrators can also add, move, edit, take out and return units, undo a change and manage locations. Each change is written to the sheet at once and recorded in Netroku's history. A repeated or similar serial number gives a warning and is still saved. **Photo of label** reads the barcode in the browser, then the printed text. Text recognition downloads its files from `cdn.jsdelivr.net` once. Only when both find no serial number is the photo sent through the source to the AI service configured there.

The web app accepts `POST {"app": "netroku", "token", "fn", "args", "who"}` and must run as its owner with access for anyone, because the token protects it:

| `fn`       | Purpose                                                                                |
| ---------- | -------------------------------------------------------------------------------------- |
| `pair`     | Store the token if none is stored yet. Refuse any other token afterwards               |
| `unpair`   | Forget the token                                                                       |
| `api_load` | Return items, models, locations and recent changes                                     |
| `api_act`  | Apply one change: `add`, `out`, `move`, `return`, `edit`, `undo`, `addloc` or `delloc` |
| `api_ocr`  | Read serial numbers from a photo                                                       |

The first server to pair is accepted, so treat the URL as a secret until Netroku is connected. **Disconnect** releases the token. If the source could not be reached, its owner must remove the token there before Netroku can connect again. The page reads the source every time it opens and shows an error instead of old stock when the source does not answer.

## Branch Configuration Generator

1. In **Automation → Branch Configuration Generator**, choose **New template**. Name the template and paste the configuration or load a UTF-8 `.txt` file up to 1 MiB.
2. Each distinct `<<NAME>>` in the text creates one parameter. Names are case-sensitive and surrounding spaces are ignored. Edit the display labels under **Settings**. You can also supply a value from the branch name or branch IP. Adding a new placeholder to the text creates a field automatically.
3. Choose **Generate** on a saved template. Enter the branch name, full branch IP and all manual parameters. For example, when the template contains `<<IP-LAN>>.65`, enter `192.0.2` to produce `192.0.2.65`. The staging engineer and customer requester are optional.
4. Choose **Generate and save .txt**. Review the saved text and download it. **History** records the template revision, branch, IP, time, signed-in account and optional names. Search across templates or use a template’s **History** button.

Templates are encrypted in the worker database. Generated files are plain text under `automation/data/results/branch-template/` on the native worker or `/data/results/branch-template/` in Docker. Protect this directory with the same access controls as configuration backups. Each generation saves a separate file. Editing or deleting a template preserves past exports. Deleting a history entry permanently removes its saved text file after confirmation.

## Automation menu changes

Endpoint and interface inventory jobs have been retired from Automation. The worker disables their schedules and retains archived results and encrypted profiles on disk. ACI and Legacy monitoring pages continue to operate independently.

## Schedules, Webex and storage

Choose hourly at a specific minute, daily at a time, weekly by weekday and time, or every 5–43,200 minutes. The default timezone is `Asia/Jakarta`, configurable via `AUTOMATION_TIMEZONE`. The worker stores schedules and run metadata in SQLite under `/data`. It runs one job at a time, processes devices concurrently within each group and skips overlapping occurrences. After downtime a due schedule is queued once. A run interrupted by restart is marked failed. Jobs time out after six hours. Use **Manual only** to pause scheduling.

Webex can use server defaults, per-feature bot token and room ID, or **Off**. Backup uses `BACKUP_WEBEX_TOKEN` and `BACKUP_WEBEX_ROOM_ID`. Both health checks default to `HEALTH_WEBEX_TOKEN` and `HEALTH_WEBEX_ROOM_ID`. Missing values show a warning and skip forwarding. Backup sends group counts and a failure workbook if needed. Health sends a summary and generated Excel reports. Delivery failures are shown separately from collection status.

See the [backup storage README](../automation/backup-storage/README.md) for step-by-step Windows and Docker instructions, monthly history and device results.

Default output lives under `/data/results`. For a dedicated disk set `AUTOMATION_BACKUP_VOLUME` to an existing absolute host folder, for example `/mnt/archive/netroku` or `D:/NetrokuBackups`, before starting Compose. Make the folder writable by container UID 10001. Choose **Backup Configuration → Settings → Worker volume → /backups** and optionally specify a subfolder. Without the host setting, `/backups` is a second Docker volume. Native workers use `AUTOMATION_BACKUP_ROOTS` for a semicolon-separated list of existing absolute folders. Use stable mount paths. Changing the selection affects future runs only. Keep earlier volumes mounted at their recorded paths to retain access.

Inventories and custom Webex credentials use AES-GCM encryption. Backup contents, raw snapshots, workbooks, archives and metadata require protected storage. Limit filesystem access, use HTTPS for the UI and manage disk capacity and retention externally. No automatic deletion runs. The adapted collectors retain the CLI's self-signed APIC certificate handling and automatic SSH host-key acceptance. Use them only on trusted management networks with restricted accounts.

## Offline checks

From `automation` with the worker environment activated, install `pytest` and run `python -m pytest -q`. The tests use temporary storage, simulated devices and mocked Webex calls. From the repository root run `bun test src/lib/navigation-scope.test.ts src/lib/global-search/search.test.ts` for navigation coverage.

## PM Projects

Open **Feature scope → Netroku Automation → Preventive Maintenance** as an administrator. Each project has its own device list, photos, encrypted login settings and run history. All administrators share these projects. Opening a project or saving a CSV does not contact devices.

1. Choose **New project**, enter a name and upload a `make_pm` devices CSV. Use **Download template** for a blank header. Only `Hostname` is required. Include `IP` to distinguish devices with the same name. Every row gets a separate folder, even when names repeat. Create another project for a new maintenance period or use **Edit device** to update a row in place. Hostname or IP changes unlink saved credentials for that row. After an RMA, replace photos and refresh evidence before generating reports.
2. Select a device and drop a file on **Front** or **Back**, or click the target to browse. Search by hostname, IP, location, model, serial number, rack or RU. Use `rack:G6 ru:32` for exact placement. The **Missing photos** filter shows devices that still need a photo. The worker accepts JPG, JPEG, PNG or 3GP up to 32 MiB per file and still images up to 40 megapixels. It extracts the first video frame, corrects image orientation and saves PNGs up to 2048 pixels on the longest side as `physical-front.png` and `physical-back.png`. Keep originals separately. A replacement changes future reports only.
3. For live evidence, use **Add credentials → Save and match**. **Merge matching devices** updates only matched logins. **Replace all credentials** drops logins omitted from the upload. Review unmatched rows before starting. Match by hostname (case insensitive) and IPv4 address where supplied. Duplicate matches are flagged and skipped. A device with a different IP or no matching login stays available for photos and reporting.
4. Choose 1–15 workers and select **Collect evidence** to run the matched devices once. Progress and downloads appear under **Evidence and reports**. The ZIP contains command images and a summary. Collection status indicates whether the worker captured evidence. Review the output to assess device health.
5. Choose **Generate Word report** to combine the latest collection summary and images with current photos. You can generate a photo-only report before collection. Expand **Word template** to download, change or restore the project's template. Review any fixed dates, inventory tables and status statements before distribution. Previous downloads remain available until the project is deleted.
6. For UCS, NDO, NDI and other manual devices, use **Manual evidence** to paste or upload individual screenshots. See the [template and evidence guide](../automation/pm/README.md#changing-templates-and-evidence) for available slots and template priority.

### Collection scope and inventory export

**All matched devices** runs every supported check on devices with credentials. **Selected devices** uses checkboxes beside each device and keeps selections across searches. **Failed devices only** retries failed connections and fully failed collections. **Missing evidence only** requests missing automatic screenshots and the commands needed to fill missing report statistics. It skips manual-only fields and physical photos.

Each collection ZIP combines the new captures with retained automatic evidence, including earlier values when retries fail. Entries can therefore have different collection times. Imported images and manual values remain separate and take precedence in Word reports.

**Export devices CSV** downloads all current devices in project order, including CPU, RAM and storage where available. Credentials, photos and project history are excluded. The New Project importer reads inventory fields only.

### Manage devices without another CSV

Use **Add device** below the project header, enter a hostname and any available inventory details, then save. The project selects the new device and clears the search and filter. You can add photos immediately. For automated collection, merge the new credentials into the project.

Select a device and choose **Remove device** beside **Edit device**. Check the device number and IP before confirming. Removal clears its login and excludes it from future collections and reports. Existing files remain on disk until project deletion. Re-adding a device creates a new folder with empty photo slots. An empty project can accept new devices.

### PM CSV formats

Use UTF-8 with comma or semicolon delimiters. The device file needs a header. The worker derives utilization from collected outputs.

```csv
No,Hostname,PN,SN,IP,Rack,RU,Location,CPU,RAM,Storage
1,SW1,C9300,EXAMPLE,192.0.2.1,A,12,DC,,,
```

The credentials file uses the following positional fields, with an optional header. The Tower layout adds a fourth field immediately before `device_type`. Use trusted inventories and management addresses only.

```csv
Location,Hostname,login_method,device_type,ip_address,username,password,ping_gw,leaf_id,apic_ip
```

Supported device types are `cisco_xe`, `cisco_nxos` and `cisco_apic`. Collection uses SSH. Leave the last three fields empty if unused. The optional gateway check accepts a device ping such as `ping 192.0.2.254`. For ACI event records, supply a numeric leaf ID and APIC IPv4 address. The worker uses that row's login for the controller as well. This integration uses the existing ACI client with certificate verification disabled.

### Storage and installation

The worker stores photos under `AUTOMATION_DATA/results/pm/<project-id>/devices/<row>-<hostname>/` and each evidence or report run under `AUTOMATION_DATA/results/pm/<project-id>/<job-id>/`. Protect and back up the data volume, including the SQLite database. Reports, photos and evidence are ordinary files. Keep the encryption key separately. Rebuild the Compose worker or install the updated `automation/requirements.txt` into the local worker environment and restart it. The worker generates a generic DOCX on demand. Keep custom templates in private storage. The evidence font ships in `automation/pm`.
