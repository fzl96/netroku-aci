# Managed devices

Use permanent logical IDs across renames and hardware changes. Allow duplicate hostnames with warnings. Keep one management address per device, unique within a network zone. Record changes to names, addresses and zones with validity periods. Start in the default zone. Moving zones later requires checking address availability, worker reachability, credentials and effective policies.

Standalone and stack are the initial arrangements. Keep independently managed peers separate. All mapped members share one site. An unmapped device may have a directly assigned site. Block contradictory stack placements. Membership history records member number and hardware identity. Later discovery adds role and last observation. Converting an existing device into a stack can preserve the logical ID when its purpose continues. Otherwise close prior assignments and create a new ID.

Lifecycle is planned, active, maintenance, suspended or decommissioned. Reachability is independent. A decommission releases the IP and closes assignments. Require an administrator to review affected equipment and end collection ownership before cutover. Keep old history accessible. Maintenance windows will control each service independently.

Operational metrics and backups ultimately reference the logical ID and the hardware assigned at collection time when known. Unknown physical ownership remains unknown. Break counter comparisons at replacement boundaries. Reassignment must never rewrite previous history.
