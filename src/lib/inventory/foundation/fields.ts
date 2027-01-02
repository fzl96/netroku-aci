export const kinds = [
  'Switch',
  'Router',
  'Access point',
  'Wireless controller',
  'APIC controller',
  'Transceiver',
] as const
export const lifecycle = [
  'IN_STOCK',
  'SPARE',
  'PLANNED',
  'STAGING',
  'IN_TRANSIT',
  'ACTIVE',
  'MAINTENANCE',
  'FAULTY',
  'RMA',
  'RETIRED',
  'DISPOSED',
  'LOST',
] as const
export const operational = [
  'PLANNED',
  'ACTIVE',
  'MAINTENANCE',
  'SUSPENDED',
  'DECOMMISSIONED',
] as const
export const sections = {
  overview: 'Overview',
  assets: 'Physical assets',
  managed: 'Managed devices',
  sites: 'Sites',
  catalog: 'Hardware catalog',
  migration: 'Migration',
  activity: 'Activity history',
}
export type Section = keyof typeof sections
export type Entity = 'assets' | 'managed' | 'sites' | 'catalog'

export const directories = {
  stacks: { entity: 'managed', title: 'Stacks', tag: 'Stack' },
  unmapped: { entity: 'managed', title: 'Unmapped devices', tag: 'Unmapped' },
  spares: { entity: 'assets', title: 'Spare equipment', tag: 'SPARE' },
  transceivers: { entity: 'assets', title: 'Transceivers', tag: 'Transceiver' },
} as const
export type DirectoryView = keyof typeof directories
