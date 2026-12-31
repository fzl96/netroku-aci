import 'server-only'
import { requireSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

// Translate only inside the signed-in page. Never redirect to a DN URL, or
// fall back to a name lookup when the original snapshot has been pruned.
export async function recordSelection(
  kind: 'bd' | 'epg',
  raw: Record<string, string | string[] | undefined>,
) {
  if (raw.recordId === undefined) return raw
  await requireSession()
  const id = typeof raw.recordId === 'string' ? raw.recordId : ''
  const apicHostId = typeof raw.apic === 'string' ? raw.apic : ''
  const query = { where: { id, apicHostId }, select: { dn: true } }
  const row =
    kind === 'bd'
      ? await prisma.bdSnapshot.findFirst(query)
      : await prisma.epgSnapshot.findFirst(query)
  return {
    ...raw,
    apic: apicHostId,
    selected: row?.dn ?? 'missing-record',
    recordId: id,
    view: 'epg',
  }
}
