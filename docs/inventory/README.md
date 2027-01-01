# Inventory operator guide

See the [architecture](architecture.md) for data ownership and the [migration guide](migration-strategy.md) for deployment and recovery.

## Using the foundation

1. Open **Inventory → Sites** and add the locations you know. Use **Add site type** for a local classification. A rack is optional.
2. In **Physical Assets**, enter equipment you own, including spares. Leave the serial blank when unknown. The system generates its NET number. Use the site filter and checkboxes to move a whole stack together. Moving to a new site clears rack placement.
3. In **Managed Devices**, create a standalone device or stack. Choose hardware by NET number, tag, label or serial. Enter a site directly only while the device is unmapped. Address and assignment changes appear on the detail page.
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
