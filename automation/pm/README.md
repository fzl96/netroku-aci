# Preventive maintenance in Netroku

Open **Netroku Automation → Preventive Maintenance**. The [operator guide](../../docs/automation.md#pm-projects) covers the project workflow and CSVs.

## How the original make_pm workflow maps to the app

| Original source | In this repository | Responsibility |
| --- | --- | --- |
| `script_pm.py` device and credentials files | `inventory.py` | Read both DC and Tower layouts, match devices and keep each row distinct. |
| `index.html` | [PM Projects](../../src/components/automation/pm-projects.tsx) and `photos.py` | Provide front and back drop targets, decode media and replace the selected photo. |
| `script_pm.py` and `core/text_to_image.py` | `capture.py` and `CascadiaMono.ttf` | Collect platform-specific output, add the device clock, calculate values and render evidence. |
| `core/aci_event_collector.py` | `capture.event_history` | Retrieve recent pod 1 events for a configured ACI node using its CSV login. |
| `Full Template PM.docx` and `generate_report` | `report.py` | Repeat the device table in inventory order and embed current photos and saved evidence. |

## Changing templates and evidence

Under **Word template**, download the current DOCX before editing it. Keep a flat `{% for dev in devices %}` … `{% endfor %}` loop with `{{ dev.hostname }}`. The worker validates the new template before replacing the project's copy. Keep customer-specific templates in private worker storage. A project template takes priority over `AUTOMATION_DATA/Full Template PM.docx`. The worker builds a generic `device.docx` in memory when neither file is present. Evidence images use [Cascadia Mono](CascadiaMono-OFL.txt). Static cover pages, dates, contract text, inventory tables and health assertions in a full template are reproduced as supplied.

For manually managed devices, select **Manual evidence**, choose a slot, then use **Paste image**, Ctrl+V on that button, drag and drop or file selection. The saved image takes priority over the equivalent automatic capture until you remove it. A GUI screenshot fills `{{ dev.pic_version }}`. Version and uptime text still come from automatic collection. Physical photos have separate front and back controls.

### Enter optional Word values

Select a device and expand **Manual Word values (optional)**. Enter any combination of CPU, memory, storage, version and uptime. Include units as you want them printed, then choose **Save Word values**. All five fields can stay blank. Each saved value takes priority over later collections for that device. Clear a value and save to restore the latest collected value or show `N/A` if unavailable. The missing-fields list reflects these choices. Saving values does not change earlier reports or collection records.

### Move a project to another Netroku installation

1. Wait for active jobs and uploads to finish. Open the project and choose **Export evidence**. Protect the ZIP as private network data. It contains readable inventory, photos, screenshots, manual Word values, the active Word template and the latest project collection with its statistics. The archive is unencrypted.
2. On the destination installation, open the **Preventive Maintenance** project list and select **Restore evidence ZIP**. Choose the original ZIP (up to 2 GiB). Leave the page open until the restored project appears. The importer creates a new project with fresh device IDs and keeps manual overrides separate from collected evidence. No device CSV is required.
3. Verify the device count, sample photos and manual values, then generate a Word report. Import credentials separately only if you want to collect again. The ZIP excludes saved logins, prior jobs and generated documents. Download any historical reports you need separately.

Use this migration workflow for Netroku exports. The **Import evidence** control inside a project handles older hostname folders and screenshot ZIPs.

### Import evidence from earlier PM runs

Open **Import evidence** and select a folder or ZIP containing paths like `SW1/show_version.png`. Hostnames match without regard to case. Use a unique hostname for each device. The importer skips unmatched or ambiguous folders and keeps existing uploads unless you enable replacement. Successful uploads persist even if another file fails. ZIP limits are 256 MiB compressed and 384 MiB of PNGs in total. For larger sets choose the folder. Individual images must fit the 32 MiB and 40 megapixel limits.

For physical photos use `fisik_depan.png` and `fisik_belakang.png` or `physical-front.png` and `physical-back.png`. For screenshots use PNGs named after these stems:

- `show_version`, `show_version_gui`, `ping_gw`, `system_resources`, `proc_cpu`, `proc_mem`
- `isis_adjacency`, `ip_ospf_neigh`, `ip_ospf_neigh_vrf`, `ip_int_br_vrf`, `ip_int_br`, `ip_bgp`
- `disk_usage`, `environment_power`, `environment_fan`, `show_logg`

Imported screenshots use the manual slots and take priority over automatic captures until removed. Images do not populate text statistics. The IOS XE C8500/C9500 combined platform output goes in the power slot.

Use **Missing Word fields** to review variables referenced by the selected template. A field can be optional for the device platform. Missing values do not block report generation.

Use **Abort collection** or **Abort Word report** to stop a queued or running job. Aborted runs stay in history. Future reports use the last completed collection with a summary.

**Delete project** permanently removes the selected project's saved inventory, credentials, photos, custom template, job history and files after confirmation. Wait for queued or running jobs to finish first.

## Data flow

`projects.py` handles the worker's PM requests. It stores the project inventory and matched logins in an encrypted profile, creates a device folder per row and queues work through `service.py`. Project IDs isolate projects even when their display names match. Changes are locked during queued or running jobs.

Each collection writes a summary keyed by device ID and an evidence ZIP. Evidence images show up to 160 lines and 180 characters per line. Each report uses one collection and the current photo set. A failed or incomplete device in that collection stays marked as such. The renderer does not fill gaps with evidence from older runs.

## Offline verification

Install the worker requirements and pytest. From `automation`, run `python -m pytest -q`. The PM tests use temporary projects, simulated device output and generated images and video. They check project isolation, login matching, file replacement, media conversion, collection results and Word downloads.
