import type { Prisma } from '@prisma/client'

export interface LegacyDeviceFilters {
  query?: string
  sites?: string[]
  deviceTypes?: string[]
}

export function buildLegacyDeviceWhere(
  filters: LegacyDeviceFilters,
): Prisma.LegacyDeviceWhereInput {
  const and: Prisma.LegacyDeviceWhereInput[] = []
  if (filters.sites?.length) and.push({ site: { in: filters.sites } })
  if (filters.deviceTypes?.length) {
    const deviceType = { in: filters.deviceTypes }
    and.push({ OR: [{ collection: null, deviceType }, { collection: { is: { deviceType } } }] })
  }
  const query = filters.query?.trim()
  if (query) {
    const contains = { contains: query, mode: 'insensitive' } as const
    and.push({
      OR: [
        { site: contains },
        { hostname: contains },
        { collection: null, OR: [{ managementIp: contains }, { deviceType: contains }] },
        { collection: { is: { OR: [{ managementIp: contains }, { deviceType: contains }] } } },
        { vendor: contains },
        { model: contains },
        { serialNumber: contains },
        { softwareVersion: contains },
        { location: contains },
      ],
    })
  }
  return and.length ? { AND: and } : {}
}

/** Inventory reads as an alphabetical roster, so hostname leads and the id
 *  keeps paging stable across duplicate hostnames. */
export const LEGACY_DEVICE_ORDER_BY: Prisma.LegacyDeviceOrderByWithRelationInput[] = [
  { hostname: 'asc' },
  { id: 'asc' },
]
