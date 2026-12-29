import { describe, expect, it } from 'bun:test'
import { DEVICE_CSV_COLUMNS } from './contract'
import { parseArpFiles, parseDeviceCsv } from './inputs'

describe('legacy device import', () => {
  const header = DEVICE_CSV_COLUMNS.join(',')
  const row = ' HQ ,edge-1,192.0.2.1,cisco_xe,operator," password,with comma ",all'

  it('normalizes identity, accepts quoted fields, and preserves credential whitespace', () => {
    const [device] = parseDeviceCsv(`\uFEFF${header}\r\n${row}\r\n`)
    expect(device).toMatchObject({
      site: 'HQ',
      siteKey: 'hq',
      hostnameKey: 'edge-1',
      mode: 'all',
      password: ' password,with comma ',
    })
  })

  it('accepts the semicolon delimiter and validates the header', () => {
    const [device] = parseDeviceCsv(
      `${DEVICE_CSV_COLUMNS.join(';')}\nHQ;edge;2001:db8::1;cisco_nxos;operator;secret;endpoint`,
    )
    expect(device.managementIp).toBe('2001:db8::1')
    expect(() => parseDeviceCsv(row)).toThrow('CSV')
  })

  it('rejects duplicate normalized identities and invalid rows without echoing passwords', () => {
    expect(() =>
      parseDeviceCsv(`${header}\n${row}\nhq,EDGE-1,192.0.2.8,cisco_ios,operator,secret,monitor`),
    ).toThrow('duplicates')
    expect(() =>
      parseDeviceCsv(`${header}\nHQ,edge,not-an-ip,cisco_ios,operator,secret,monitor`),
    ).toThrow('Device row 2 has an invalid management_ip.')
  })
})

describe('F5 ARP set import', () => {
  it('keeps the later mapping in filename order and reports conflicts', () => {
    const result = parseArpFiles([
      { name: 'z.txt', text: 'Net::Arp\nentry  192.0.2.8  00:11:22:33:44:55' },
      {
        name: 'a.txt',
        text: 'Net::Arp\nentry  192.0.2.7%1  0011.2233.4455\nentry  192.0.2.1  incomplete',
      },
    ])
    expect(result.lookup).toEqual({ '00:11:22:33:44:55': '192.0.2.8' })
    expect(result.preview).toMatchObject({
      files: 2,
      entries: 1,
      conflictCount: 1,
      conflicts: [
        { mac: '00:11:22:33:44:55', previous: '192.0.2.7', ip: '192.0.2.8', file: 'z.txt' },
      ],
    })
  })

  it('rejects a set if a supplied file is not an ARP export or contains malformed mappings', () => {
    expect(() => parseArpFiles([{ name: 'other.txt', text: 'running-config' }])).toThrow('Net::Arp')
    expect(() =>
      parseArpFiles([{ name: 'bad.txt', text: 'Net::Arp\nentry  bad-ip  00:11:22:33:44:55' }]),
    ).toThrow('invalid ARP mapping')
    expect(() => parseArpFiles([{ name: 'empty.txt', text: 'Net::Arp' }])).toThrow(
      'complete entries',
    )
  })
})
