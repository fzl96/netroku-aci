import { describe, expect, it } from 'bun:test'
import { buildLegacyDeviceWhere, LEGACY_DEVICE_ORDER_BY } from './filters'

describe('legacy device queries', () => {
  it('combines identity search with site and type filters', () => {
    const deviceType = { in: ['cisco_ios'] }
    const contains = { contains: '9300', mode: 'insensitive' }
    expect(
      buildLegacyDeviceWhere({
        query: '9300',
        sites: ['Jakarta'],
        deviceTypes: ['cisco_ios'],
      }),
    ).toEqual({
      AND: [
        { site: { in: ['Jakarta'] } },
        { OR: [{ collection: null, deviceType }, { collection: { is: { deviceType } } }] },
        {
          OR: [
            { site: { contains: '9300', mode: 'insensitive' } },
            { hostname: { contains: '9300', mode: 'insensitive' } },
            { collection: null, OR: [{ managementIp: contains }, { deviceType: contains }] },
            { collection: { is: { OR: [{ managementIp: contains }, { deviceType: contains }] } } },
            { vendor: { contains: '9300', mode: 'insensitive' } },
            { model: { contains: '9300', mode: 'insensitive' } },
            { serialNumber: { contains: '9300', mode: 'insensitive' } },
            { softwareVersion: { contains: '9300', mode: 'insensitive' } },
            { location: { contains: '9300', mode: 'insensitive' } },
          ],
        },
      ],
    })
  })

  it('returns an empty filter when nothing is selected', () => {
    expect(buildLegacyDeviceWhere({})).toEqual({})
  })

  it('orders the roster by hostname with a stable id tie-breaker', () => {
    expect(LEGACY_DEVICE_ORDER_BY).toEqual([{ hostname: 'asc' }, { id: 'asc' }])
  })
})
