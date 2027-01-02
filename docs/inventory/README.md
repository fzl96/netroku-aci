# Inventory operator guide

See the [architecture](architecture.md) for data ownership and the [migration guide](migration-strategy.md) for deployment and recovery.

## Registering a device

Open **Inventory → Overview → Add device** as an administrator. The same form is available from **Devices → All Devices** and **Assets → All Assets**. Choose the workflow that fits the equipment.

| Choice              | What gets saved                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| Operational device  | One managed device linked to one new or existing physical asset.                                             |
| Spare equipment     | One physical asset marked Spare. No hostname or IP is required.                                              |
| Unidentified device | A standalone or stack identity with no hardware. You can assign a site directly until the hardware is known. |
| Stack               | One managed device linked to 2–32 numbered members. Mix new and existing assets in a single submission.      |

Choose **Existing asset** for hardware already recorded. Search by NET number, serial, tag, model or label. Linking preserves the existing lifecycle and placement. If you put a spare into service, update its physical lifecycle separately. Existing stacks from Device Directory must be assigned together.

For new hardware, leave unknown serials blank. Netroku assigns a NET number. For operational devices, a blank asset label defaults to the hostname. Stacks also include the member number. Select the stack site once. Existing members with a known location determine that site. You can still choose a different rack and U position for each member.

**Register** saves everything in one transaction and opens the new record. A conflict cancels the whole submission. Registration does not start monitoring or backup jobs.

## Working with inventory

1. Under **Locations → Sites**, add the locations you know. Use **Add site type** for a local classification. A rack is optional.
2. Under **Assets**, open **All Assets**, **Spare Equipment** or **Transceivers**. Use **Add asset** for other stock. Use the site filter and checkboxes to move a whole stack together. Moving to a new site clears rack placement.
3. Under **Devices**, use **Stacks** or **Unmapped Devices** to narrow the list. Open a device and edit its hardware assignments when you identify the equipment. The detail page tracks address and assignment changes.
4. Use **Migration** to preview equipment already in the Device Directory. Creating a managed device manually for a candidate first removes that candidate from the next automatic proposal. Previously assigned hardware is never automatically re-enrolled after decommissioning.
5. Check **Activity History** for recent changes. Open an individual record for its history. The directory supports text, site and category filters together. Named views and column choices are saved per user in the current browser.

### CSV registration

Download **Template** from the desired directory. **Export** includes the filtered records and, for assets, their assigned NET numbers. Use the template for new records. CSV registration creates records only. Use the detail page to edit or attach hardware. Each file is committed in one transaction after review. A failed row rolls back the entire batch.

Import sites before assets. Supply site names and rack names exactly as shown. Enter equipment types as listed in the form, lifecycle values in uppercase with underscores, and stack capability as `true` or `false`. The default asset status is `IN_STOCK`. Managed devices default to `PLANNED` and `Standalone`. A minimal asset file can contain just the following columns.

```csv
name,kind,vendor,model,serial,status,site,location
Spare 1,Switch,Cisco,C9300,,SPARE,Head Office,Shelf 3
```

Each file can contain up to 2,000 rows. Split large files into smaller batches when prompted. Existing collector settings and historical backup ownership remain unchanged.
