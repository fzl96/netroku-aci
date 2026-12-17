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

The eight optional file stems are `show_version`, `show_version_gui`, `ping_gw`, `ip_int_br`, `proc_cpu`, `disk_usage`, `environment_power` and `show_logg`. The IOS XE C8500/C9500 handling follows `script_pm-new.py` and puts the combined platform output in the power slot.

**Delete project** permanently removes the selected project's saved inventory, credentials, photos, custom template, job history and files after confirmation. Wait for queued or running jobs to finish first.

## Data flow

`projects.py` handles the worker's PM requests. It stores the project inventory and matched logins in an encrypted profile, creates a device folder per row and queues work through `service.py`. Project IDs isolate projects even when their display names match. Changes are locked during queued or running jobs.

Each collection writes a summary keyed by device ID and an evidence ZIP. Evidence images show up to 160 lines and 180 characters per line. Each report uses one collection and the current photo set. A failed or incomplete device in that collection stays marked as such. The renderer does not fill gaps with evidence from older runs.

## Offline verification

Install the worker requirements and pytest. From `automation`, run `python -m pytest -q`. The PM tests use temporary projects, simulated device output and generated images and video. They check project isolation, login matching, file replacement, media conversion, collection results and Word downloads.
