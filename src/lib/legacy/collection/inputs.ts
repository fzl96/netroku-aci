import { isIP } from 'node:net'
import Papa from 'papaparse'
import { z } from 'zod'
import { normalizeLegacyKey } from '@/lib/legacy-ingest/common'
import { DEVICE_CSV_COLUMNS, MAX_CSV_BYTES, type ArpImportPreview } from './contract'

export class CollectionInputError extends Error {}

const csvDevice = z.tuple([
  z.string().trim().min(1).max(100),
  z.string().trim().min(1).max(200),
  z
    .string()
    .trim()
    .refine((value) => isIP(value) !== 0),
  z.enum(['cisco_ios', 'cisco_xe', 'cisco_nxos']),
  z.string().trim().min(1).max(256),
  z.string().min(1).max(1024),
  z.enum(['monitor', 'endpoint', 'all']),
])

export function parseDeviceCsv(csv: string) {
  if (Buffer.byteLength(csv) > MAX_CSV_BYTES) {
    throw new CollectionInputError('The device CSV must be 1 MB or smaller.')
  }
  const parsed = Papa.parse<string[]>(csv, {
    delimitersToGuess: [',', ';'],
    skipEmptyLines: 'greedy',
  })
  if (parsed.errors.length) {
    throw new CollectionInputError('Invalid CSV. Check the quoting and use the template headers.')
  }
  const [header, ...records] = parsed.data
  if (
    header?.length !== DEVICE_CSV_COLUMNS.length ||
    !DEVICE_CSV_COLUMNS.every((column, index) => header[index].trim().toLowerCase() === column)
  ) {
    throw new CollectionInputError('Use the columns and column order in the device CSV template.')
  }
  if (!records.length || records.length > 2_000) {
    throw new CollectionInputError('The device CSV must contain 1 to 2,000 device rows.')
  }

  const seen = new Set<string>()
  return records.map((record, index) => {
    const row = index + 2
    const candidate = record.map((cell, column) => (column === 5 ? cell : cell.trim()))
    const result = csvDevice.safeParse(candidate)
    if (!result.success) {
      const column = DEVICE_CSV_COLUMNS[Number(result.error.issues[0]?.path[0])]
      throw new CollectionInputError(
        column
          ? `Device row ${row} has an invalid ${column}.`
          : `Device row ${row} must have seven columns.`,
      )
    }
    const [site, hostname, managementIp, deviceType, username, password, mode] = result.data
    const siteKey = normalizeLegacyKey(site)
    const hostnameKey = normalizeLegacyKey(hostname)
    const identity = JSON.stringify([siteKey, hostnameKey])
    if (seen.has(identity)) {
      throw new CollectionInputError(
        `Device row ${row} duplicates a site and hostname in this file.`,
      )
    }
    seen.add(identity)
    return {
      site,
      siteKey,
      hostname,
      hostnameKey,
      managementIp,
      deviceType,
      username,
      password,
      mode,
    }
  })
}

export function parseArpFiles(files: Array<{ name: string; text: string }>) {
  const lookup: Record<string, string> = {}
  const names = new Set<string>()
  const conflicts: ArpImportPreview['conflicts'] = []
  let conflictCount = 0
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const { name, text } of sorted) {
    if (!name.toLowerCase().endsWith('.txt') || names.has(name)) {
      throw new CollectionInputError('Choose F5 .txt exports with distinct filenames.')
    }
    names.add(name)
    let inArp = false
    for (const line of text.split(/\r?\n/)) {
      if (line.includes('Net::Arp')) {
        inArp = true
        continue
      }
      if (!inArp || !line.trim() || line.includes('----')) continue

      const columns = line.trim().split(/\s{2,}/)
      if (columns.length < 3 || columns[2].toLowerCase() === 'incomplete') continue
      const rawMac = columns[2].replace(/[^0-9a-f]/gi, '')
      const ip = columns[1].split('%')[0].trim()
      const validIp = Boolean(isIP(ip))
      const mac = rawMac.length === 12 ? rawMac.toLowerCase().match(/../g)?.join(':') : undefined
      if (!validIp && !mac) continue
      if (!validIp || !mac) {
        throw new CollectionInputError(`${name} contains an invalid ARP mapping.`)
      }
      const previous = lookup[mac]
      if (previous && previous !== ip) {
        conflictCount += 1
        if (conflicts.length < 50) conflicts.push({ mac, previous, ip, file: name })
      }
      lookup[mac] = ip
    }
    if (!inArp) throw new CollectionInputError(`${name} has no Net::Arp section.`)
  }
  const entries = Object.keys(lookup).length
  if (!entries || entries > 100_000) {
    throw new CollectionInputError('The ARP set must contain 1 to 100,000 complete entries.')
  }

  return { lookup, preview: { files: files.length, entries, conflictCount, conflicts } }
}
