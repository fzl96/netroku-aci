import {
  IconServer,
  IconDatabase,
  IconAffiliate,
  IconPlugConnected,
  IconRouter,
  IconDeviceDesktopSearch,
  IconActivity,
  IconServer2,
  IconUsers,
  IconSettings,
  IconLogout,
  IconLayoutDashboard,
  IconHistory,
  IconTopologyStar3,
  IconBook,
  IconHeartbeat,
  IconClockPlay,
  IconBoxSeam,
  IconShieldLock,
  IconTemplate,
  IconCalendarOff,
  IconClipboardCheck,
  IconShieldExclamation,
  IconWifi,
} from '@tabler/icons-react'

// ─── Nav structure ────────────────────────────────────────────────────────────

export type NavChild = {
  href?: string
  label: string
  children?: NavChild[]
}

type NavItem = {
  href?: string
  label: string
  sidebarLabel?: string
  icon: React.ReactNode
  children?: NavChild[]
  adminOnly?: boolean
  action?: 'logout'
  apicParam?: true
}

type NavSection = { group: string; items: NavItem[] }

export const ACI_NAV: NavSection[] = [
  {
    group: '',
    items: [
      {
        href: '/dashboard',
        label: 'Dashboard',
        icon: <IconLayoutDashboard size={15} stroke={1.75} />,
      },
      {
        href: '/docs',
        label: 'Documentation',
        icon: <IconBook size={15} stroke={1.75} />,
      },
      {
        href: '/backups',
        label: 'Backups',
        icon: <IconDatabase size={15} stroke={1.75} />,
      },
      {
        href: '/inventory',
        label: 'Inventory',
        icon: <IconBoxSeam size={15} stroke={1.75} />,
      },
    ],
  },
  {
    group: 'Infrastructure',
    items: [
      {
        href: '/apic-hosts',
        label: 'APIC Hosts',
        icon: <IconRouter size={15} stroke={1.75} />,
        adminOnly: true,
      },
      {
        href: '/scheduler',
        label: 'Scheduler',
        icon: <IconClockPlay size={15} stroke={1.75} />,
        adminOnly: true,
      },
      {
        href: '/epgs',
        label: 'EPG',
        icon: <IconTopologyStar3 size={15} stroke={1.75} />,
        apicParam: true,
      },
      {
        href: '/bds',
        label: 'Bridge Domains',
        icon: <IconDatabase size={15} stroke={1.75} />,
        apicParam: true,
      },
      {
        href: '/endpoints',
        label: 'Endpoints',
        icon: <IconDeviceDesktopSearch size={15} stroke={1.75} />,
        apicParam: true,
      },
      {
        href: '/nodes',
        label: 'Nodes',
        icon: <IconServer2 size={15} stroke={1.75} />,
        apicParam: true,
      },
      {
        href: '/interface-health',
        label: 'Interfaces',
        icon: <IconActivity size={15} stroke={1.75} />,
        apicParam: true,
      },
    ],
  },
  {
    group: 'Workflows',
    items: [
      {
        href: '/bridge-domains',
        label: 'Bridge Domains',
        icon: <IconDatabase size={15} stroke={1.75} />,
        children: [
          {
            href: '/bridge-domains/l2',
            label: 'L2 Only',
            children: [
              { href: '/bridge-domains/l2/deploy', label: 'Deploy' },
              { href: '/bridge-domains/l2/rollback', label: 'Rollback' },
            ],
          },
          {
            href: '/bridge-domains/l3',
            label: 'L3',
            children: [
              { href: '/bridge-domains/l3/deploy', label: 'Deploy' },
              { href: '/bridge-domains/l3/rollback', label: 'Rollback' },
            ],
          },
        ],
      },
      {
        href: '/bridge-domains/epgs',
        label: 'EPG',
        icon: <IconAffiliate size={15} stroke={1.75} />,
        children: [
          { href: '/bridge-domains/epgs/deploy', label: 'Deploy' },
          { href: '/bridge-domains/epgs/rollback', label: 'Rollback' },
        ],
      },
      {
        href: '/esgs',
        label: 'ESG',
        icon: <IconShieldLock size={15} stroke={1.75} />,
        children: [
          { href: '/esgs/deploy', label: 'Deploy' },
          { href: '/esgs/rollback', label: 'Rollback' },
          {
            href: '/esgs/selectors',
            label: 'Selectors',
            children: [
              { href: '/esgs/selectors/deploy', label: 'Add' },
              { href: '/esgs/selectors/rollback', label: 'Rollback' },
            ],
          },
        ],
      },
      {
        href: '/static-ports',
        label: 'Static Ports',
        icon: <IconServer size={15} stroke={1.75} />,
        children: [
          { href: '/static-ports/deploy', label: 'Deploy' },
          { href: '/static-ports/rollback', label: 'Rollback' },
        ],
      },
      {
        href: '/interface-selectors',
        label: 'Interface Selectors',
        icon: <IconPlugConnected size={15} stroke={1.75} />,
        children: [
          { href: '/interface-selectors/deploy', label: 'Deploy' },
          { href: '/interface-selectors/rollback', label: 'Rollback' },
        ],
      },
    ],
  },
  {
    group: 'System',
    items: [
      {
        href: '/history',
        label: 'History',
        icon: <IconHistory size={15} stroke={1.75} />,
      },
      {
        href: '/settings',
        label: 'Settings',
        icon: <IconSettings size={15} stroke={1.75} />,
      },
      {
        href: '/users',
        label: 'Users',
        icon: <IconUsers size={15} stroke={1.75} />,
        adminOnly: true,
      },
      {
        label: 'Logout',
        icon: <IconLogout size={15} stroke={1.75} />,
        action: 'logout',
      },
    ],
  },
]

export const AUTOMATION_NAV: NavSection = {
  group: 'Automation',
  items: [
    {
      href: '/automation/backup',
      label: 'Backup Configuration',
      icon: <IconDatabase size={15} />,
      adminOnly: true,
    },
    {
      href: '/automation/branch-template',
      label: 'Branch Configuration Generator',
      sidebarLabel: 'Branch Configuration',
      icon: <IconTemplate size={15} />,
      adminOnly: true,
    },
    {
      label: 'Branches',
      icon: <IconClipboardCheck size={15} />,
      adminOnly: true,
      children: [
        { href: '/automation/branch-discovery', label: 'Branches & HO' },
        { href: '/automation/branch-audit', label: 'Branch Audit' },
        { href: '/automation/cutover', label: 'Cutover' },
      ],
    },
    {
      href: '/automation/health',
      label: 'Health Check',
      icon: <IconHeartbeat size={15} />,
      adminOnly: true,
    },
    {
      href: '/automation/pm',
      label: 'Preventive Maintenance',
      icon: <IconBook size={15} />,
      adminOnly: true,
    },
    {
      href: '/automation/security-advisories',
      label: 'Security Advisories',
      icon: <IconShieldExclamation size={15} />,
      adminOnly: true,
    },
    {
      href: '/automation/wlc-checklist',
      label: 'WLC Checklist',
      icon: <IconWifi size={15} />,
      adminOnly: true,
    },
  ],
}

export const LEGACY_INFRASTRUCTURE: NavSection = {
  group: 'Infrastructure',
  items: [
    {
      href: '/legacy/devices',
      label: 'Devices',
      icon: <IconServer2 size={15} stroke={1.75} />,
    },
    {
      href: '/legacy/health',
      label: 'Health',
      icon: <IconHeartbeat size={15} stroke={1.75} />,
    },
    {
      href: '/legacy/interfaces',
      label: 'Interfaces',
      icon: <IconActivity size={15} stroke={1.75} />,
    },
    {
      href: '/legacy/endpoints',
      label: 'Endpoints',
      icon: <IconDeviceDesktopSearch size={15} stroke={1.75} />,
    },
    {
      href: '/legacy/lifecycle',
      label: 'Lifecycle',
      icon: <IconCalendarOff size={15} stroke={1.75} />,
    },
  ],
}

export const INVENTORY_NAV: NavSection[] = [
  {
    group: '',
    items: [
      { href: '/inventory', label: 'Overview', icon: <IconLayoutDashboard size={15} /> },
      {
        label: 'Devices',
        icon: <IconRouter size={15} />,
        children: [
          { href: '/inventory/managed', label: 'All Devices' },
          { href: '/inventory/stacks', label: 'Stacks' },
          { href: '/inventory/unmapped', label: 'Unmapped Devices' },
        ],
      },
      {
        label: 'Assets',
        icon: <IconServer size={15} />,
        children: [
          { href: '/inventory/assets', label: 'All Assets' },
          { href: '/inventory/spares', label: 'Spare Equipment' },
          { href: '/inventory/transceivers', label: 'Transceivers' },
        ],
      },
    ],
  },
  {
    group: 'Locations',
    items: [
      { href: '/inventory/sites', label: 'Sites', icon: <IconTopologyStar3 size={15} /> },
      { href: '/inventory/racks', label: 'Racks', icon: <IconServer2 size={15} /> },
    ],
  },
  {
    group: 'Management',
    items: [
      { href: '/inventory/catalog', label: 'Hardware Catalog', icon: <IconBoxSeam size={15} /> },
      {
        href: '/inventory/discovered',
        label: 'Discovered Devices',
        icon: <IconDeviceDesktopSearch size={15} />,
      },
      {
        href: '/inventory/compliance',
        label: 'Compliance',
        icon: <IconClipboardCheck size={15} />,
      },
      {
        href: '/inventory/collection',
        label: 'Collection',
        adminOnly: true,
        icon: <IconRouter size={15} />,
      },
      {
        href: '/inventory/health',
        label: 'Inventory Health',
        icon: <IconClipboardCheck size={15} />,
      },
      {
        href: '/inventory/review',
        label: 'Merges & Replacements',
        adminOnly: true,
        icon: <IconHistory size={15} />,
      },
      { href: '/inventory/activity', label: 'Activity History', icon: <IconHistory size={15} /> },
      {
        href: '/inventory/migration',
        label: 'Migration',
        adminOnly: true,
        icon: <IconDatabase size={15} />,
      },
    ],
  },
  {
    group: 'Related',
    items: [
      { href: '/inventory/warehouse', label: 'Warehouse Stock', icon: <IconBoxSeam size={15} /> },

      ...ACI_NAV[0].items.filter((i) => i.href !== '/inventory'),
    ],
  },
  ACI_NAV[ACI_NAV.length - 1],
]
