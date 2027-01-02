import 'server-only'

import { cache } from 'react'
import type { DeviceStatus, InventorySourceKind, Prisma, StackRole } from '@prisma/client'
import { unstable_cache } from 'next/cache'
import { prisma } from '@/lib/prisma'
import { authorizeInventoryRead, readInventoryData } from '@/lib/inventory/authorize'
import { INVENTORY_CACHE_SECONDS, INVENTORY_TAG } from '@/lib/inventory/cache'
import {
  buildDeviceWhere,
  deviceListWindow,
  hasActiveDeviceFilters,
  type DeviceListParams,
} from './params'
import type { DeviceExportRequest } from '@/lib/schemas/device-export'

// Device's rack/deviceStack relations carry fields (address, coordinates,
// heightU, timestamps…) this purpose never shows. `include` would fetch —
// and forward to the client — all of them; `select` keeps the query and the
// declared Safe* types in lockstep.
const DEVICE_SCALAR_SELECT = {
  id: true,
  name: true,
  serialNumber: true,
  assetTag: true,
  managementIp: true,
  status: true,
  site: { select: { id: true, name: true } },
  rackId: true,
  rackPosition: true,
  deviceStackId: true,
  stackMember: true,
  stackRole: true,
  vendor: true,
  model: true,
  version: true,
  source: {
    select: {
      id: true,
      kind: true,
      sourceLabel: true,
      conflictReason: true,
      nodeSnapshotId: true,
      legacyDeviceId: true,
    },
  },
  heightU: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.DeviceSelect

const RACK_WITH_SITE_SELECT = {
  id: true,
  name: true,
  site: { select: { id: true, name: true } },
} satisfies Prisma.RackSelect

const DEVICE_LIST_SELECT = {
  ...DEVICE_SCALAR_SELECT,
  rack: { select: RACK_WITH_SITE_SELECT },
  deviceStack: {
    select: { id: true, name: true, source: { select: { kind: true } } },
  },
} satisfies Prisma.DeviceSelect

export type SafeDeviceStack = {
  id: string
  name: string
  source?: { kind: InventorySourceKind } | null
  memberCount?: number
  members?: Array<{
    id: string
    name: string
    stackMember: number | null
    stackRole: StackRole | null
  }>
}

export type SafeDevice = {
  site?: { id: string; name: string } | null
  version?: string | null
  source?: {
    id: string
    kind: InventorySourceKind
    sourceLabel: string
    conflictReason: string | null
    nodeSnapshotId: string | null
    legacyDeviceId: string | null
  } | null
  id: string
  name: string
  serialNumber: string
  assetTag: string | null
  managementIp: string | null
  status: DeviceStatus
  rackId: string | null
  rackPosition: number | null
  deviceStackId: string | null
  stackMember: number | null
  stackRole: StackRole | null
  vendor: string
  model: string
  heightU: number
  createdAt: Date
  updatedAt: Date
}

export type SafeDeviceWithRack = SafeDevice & {
  rack: { id: string; name: string; site: { id: string; name: string } } | null
  deviceStack: SafeDeviceStack | null
}

export type SafeDeviceDetail = SafeDeviceWithRack & {
  rack: (NonNullable<SafeDeviceWithRack['rack']> & { heightU: number }) | null
  deviceStack:
    | (SafeDeviceStack & {
        devices: Array<{
          id: string
          name: string
          serialNumber: string | null
          stackMember: number | null
          stackRole: StackRole | null
          rackPosition: number | null
          rack: { name: string } | null
        }>
      })
    | null
}

export type DeviceCatalogEntry = {
  id: string
  name: string
  serialNumber: string | null
  rackId: string | null
  rackPosition: number | null
  rack?: { name: string } | null
  deviceStack?: SafeDeviceStack | null
  stackMember?: number | null
  stackRole?: StackRole | null
  vendor: string
  model: string
  heightU: number
}

export type DeviceListPage = {
  devices: SafeDeviceWithRack[]
  total: number
  allTotal: number
  page: number
  pageSize: number
}

export type DevicesLoadState<T> = { kind: 'ready'; data: T } | { kind: 'unauthorized' }

export type DevicesResultsPayload = {
  params: DeviceListParams
  role: 'admin' | 'member'
  page: DeviceListPage
  stacks: SafeDeviceStack[]
  sites: Array<{ id: string; name: string }>
}

type RawDevice = Omit<SafeDevice, 'serialNumber'> & { serialNumber: string | null }

export function toSafe(device: RawDevice): SafeDevice {
  return {
    id: device.id,
    name: device.name,
    serialNumber: device.serialNumber ?? '',
    site: device.site,
    assetTag: device.assetTag,
    managementIp: device.managementIp,
    status: device.status,
    rackId: device.rackId,
    rackPosition: device.rackPosition,
    deviceStackId: device.deviceStackId,
    stackMember: device.stackMember,
    stackRole: device.stackRole,
    vendor: device.vendor,
    model: device.model,
    version: device.version,
    source: device.source
      ? {
          id: device.source.id,
          kind: device.source.kind,
          sourceLabel: device.source.sourceLabel,
          conflictReason: device.source.conflictReason,
          nodeSnapshotId: device.source.nodeSnapshotId,
          legacyDeviceId: device.source.legacyDeviceId,
        }
      : device.source,
    heightU: device.heightU,
    createdAt: device.createdAt,
    updatedAt: device.updatedAt,
  }
}

export function toSafeWithRack(
  device: RawDevice & {
    rack: { id: string; name: string; site: { id: string; name: string } } | null
    deviceStack: {
      id: string
      name: string
      source?: { kind: InventorySourceKind } | null
      devices?: Array<{
        id: string
        name: string
        stackMember: number | null
        stackRole: StackRole | null
      }>
    } | null
  },
): SafeDeviceWithRack {
  return {
    ...toSafe(device),
    rack: device.rack,
    deviceStack: device.deviceStack
      ? {
          id: device.deviceStack.id,
          name: device.deviceStack.name,
          source: device.deviceStack.source,
          memberCount: device.deviceStack.devices?.length,
          members: device.deviceStack.devices,
        }
      : null,
  }
}

const cacheOptions = { tags: [INVENTORY_TAG], revalidate: INVENTORY_CACHE_SECONDS }

export async function getDevices(params: DeviceListParams): Promise<DeviceListPage> {
  await authorizeInventoryRead()
  return readInventoryData(() =>
    unstable_cache(
      async () => {
        const where = buildDeviceWhere(params)
        const totalPromise = prisma.device.count({ where })
        const [total, allTotal] = await Promise.all([
          totalPromise,
          hasActiveDeviceFilters(params) ? prisma.device.count() : totalPromise,
        ])
        const window = deviceListWindow(params.page, total)
        const devices = await prisma.device.findMany({
          where,
          orderBy: { name: 'asc' },
          skip: window.skip,
          take: window.take,
          select: DEVICE_LIST_SELECT,
        })
        return {
          devices: devices.map(toSafeWithRack),
          total,
          allTotal,
          page: window.page,
          pageSize: window.take,
        }
      },
      [
        'inventory',
        'devices',
        'list',
        params.query,
        params.sites.join(','),
        params.sources.join(','),
        String(params.page),
      ],
      cacheOptions,
    )(),
  )
}

/** Exports use the same predicates and columns as the list, across every page. */
export async function getDeviceExportData(
  selection: DeviceExportRequest,
): Promise<SafeDeviceWithRack[]> {
  await authorizeInventoryRead()
  return readInventoryData(async () => {
    const devices = await prisma.device.findMany({
      where: selection.scope === 'all' ? {} : buildDeviceWhere({ ...selection.filters, page: 1 }),
      select: DEVICE_LIST_SELECT,
      orderBy: { name: 'asc' },
    })
    return devices.map(toSafeWithRack)
  })
}

export async function getMergedAsset(id: string) {
  await authorizeInventoryRead()
  return readInventoryData(async () => {
    const [merged] = await prisma.$queryRaw<
      { survivor: string }[]
    >`SELECT survivor FROM inventory.redirect WHERE entity='device' AND old_id=${id}`
    return merged
  })
}

/** Wrapped in React `cache()` so a detail page's `generateMetadata` and its
 *  render both resolving the same id within one request share this read. */
export const getDeviceById = cache(async (id: string): Promise<SafeDeviceDetail | null> => {
  await authorizeInventoryRead()
  return readInventoryData(() =>
    unstable_cache(
      async () => {
        const device = await prisma.device.findUnique({
          where: { id },
          select: {
            ...DEVICE_SCALAR_SELECT,
            rack: { select: { ...RACK_WITH_SITE_SELECT, heightU: true } },
            deviceStack: {
              select: {
                id: true,
                name: true,
                devices: {
                  where: { id: { not: id } },
                  select: {
                    id: true,
                    name: true,
                    serialNumber: true,
                    stackMember: true,
                    stackRole: true,
                    rackPosition: true,
                    rack: { select: { name: true } },
                  },
                  orderBy: [{ stackRole: 'asc' }, { stackMember: 'asc' }, { name: 'asc' }],
                },
              },
            },
          },
        })
        if (!device) return null
        return {
          ...toSafe(device),
          rack: device.rack,
          deviceStack: device.deviceStack,
        }
      },
      ['inventory', 'devices', 'detail', id],
      cacheOptions,
    )(),
  )
})

export async function getAllDevices(): Promise<DeviceCatalogEntry[]> {
  await authorizeInventoryRead()
  return readInventoryData(() =>
    unstable_cache(
      () =>
        prisma.device.findMany({
          select: {
            id: true,
            name: true,
            serialNumber: true,
            rackId: true,
            rackPosition: true,
            rack: { select: { name: true } },
            deviceStack: { select: { id: true, name: true } },
            stackMember: true,
            stackRole: true,
            vendor: true,
            model: true,
            heightU: true,
          },
          orderBy: { name: 'asc' },
        }),
      ['inventory', 'devices', 'catalog'],
      cacheOptions,
    )(),
  )
}

export async function getDeviceStacks(): Promise<SafeDeviceStack[]> {
  await authorizeInventoryRead()
  return readInventoryData(() =>
    unstable_cache(
      async () => {
        const stacks = await prisma.deviceStack.findMany({
          select: {
            id: true,
            name: true,
            devices: {
              select: { id: true, name: true, stackMember: true, stackRole: true },
              orderBy: [{ stackRole: 'asc' }, { stackMember: 'asc' }],
            },
          },
          orderBy: { name: 'asc' },
        })
        return stacks.map((stack) => ({
          id: stack.id,
          name: stack.name,
          memberCount: stack.devices.length,
          members: stack.devices,
        }))
      },
      ['inventory', 'devices', 'stacks'],
      cacheOptions,
    )(),
  )
}
