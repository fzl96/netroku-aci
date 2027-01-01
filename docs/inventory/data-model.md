# Data ownership

The PostgreSQL rollout is additive. Keep existing public device IDs, stacks, sites, racks and their foreign keys operational. Keep the original device URLs reachable. A human-readable NET number supplements the stable asset key. A separate logical ID owns hostname, primary management IP, lifecycle and service enrollment.

Use the inventory schema for new registry tables and the collection schema for network zones and subsequently the scheduler. Backups retains its partitioned command history. Existing public tables stay available to Prisma consumers. Use parameterized queries for cross-schema operations and serialize writes with the Inventory transaction lock.

An active assignment connects one physical asset to one logical device. A standalone device accepts at most one asset. A stack has numbered members. An unmapped logical device has no active assignments. Closing an assignment preserves both asset and logical IDs. History periods are half-open in UTC. Never infer an unobserved start time from the age of a backup.

Inventory owns location, intended identity, lifecycle, tags, policy and assignments. Observed hostname, version and last seen are technical evidence. Populate missing model data from trusted observations and review conflicts. A changed serial requires replacement review. Separate intended and observed fields as each existing writer moves to the registry.

Audit changes with actor, time, source, previous and next values, optional ticket and reason. Restrict hard deletion to mistakes without historical relationships. Retire equipment and decommission operational identities to preserve history.
