# Inventory architecture

Inventory is the shared registry for all network equipment, including offline spares, and the operational identities that run on that hardware. A new managed device can be identified before anyone has confirmed its serial. Registering equipment never starts a collection job by itself.

The dedicated workspace separates **Physical Assets** from **Managed Devices**. A four-member stack appears once in managed-device counts and four times in physical counts. Use Sites for a branch with no racks and Racks for placement. Warehouse Stock remains a separate application with its own source and movements. A warehouse site has no automatic connection to that application.

Signed-in users read Inventory. Administrators change records, approve discovery, import CSVs and manage policy. Operator actions must be attributable. No credentials belong in change records, exports or previews. Preserve the existing backup access rules.

## Design documents

- [Data ownership and boundaries](data-model.md)
- [Physical assets and locations](physical-assets.md)
- [Managed devices and identity](logical-devices.md)
- [Discovery and reconciliation](discovery-and-reconciliation.md)
- [Collection architecture](collection-architecture.md)
- [Migration and recovery](migration-strategy.md)
- [Delivery phases and scope](implementation-roadmap.md)

These documents describe the agreed target. The roadmap separates the foundation from later services.
