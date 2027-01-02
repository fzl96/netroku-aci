import { dispatch } from '@/lib/inventory/collection/bridge'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { encrypt } from '@/lib/crypto'
import { prisma } from '@/lib/prisma'
import { runResultSchema, type CollectionRunResult, type CollectionStatus } from './contract'
import { CollectionInputError, type parseArpFiles, type parseDeviceCsv } from './inputs'

const SETTINGS = { id: 1 }
const LEASE_MS = 5 * 60_000
const scheduleSelect = {
  enabled: true,
  intervalMinutes: true,
  nextRunAt: true,
  requestedAt: true,
  runId: true,
  startedAt: true,
  leaseUntil: true,
} as const

async function lockSchedule(tx: Prisma.TransactionClient) {
  // The migration seeds this singleton. All writes to collection configuration
  // and all worker claims share its row lock to take one coherent input snapshot.
  await tx.$queryRaw`SELECT id FROM legacy_collection_settings WHERE id = 1 FOR UPDATE`
  return tx.legacyCollectionSettings.findUniqueOrThrow({ where: SETTINGS, select: scheduleSelect })
}

function nextRun(now: Date, minutes: number) {
  return new Date(now.getTime() + minutes * 60_000)
}

export async function readCollectionStatus(): Promise<CollectionStatus> {
  const { excluded } = await dispatch(prisma, true)
  const [settings, managedDevices] = await Promise.all([
    prisma.legacyCollectionSettings.findUniqueOrThrow({
      where: SETTINGS,
      select: {
        ...scheduleSelect,
        lastRun: true,
        arpUpdatedAt: true,
        arpEntryCount: true,
        arpFileCount: true,
      },
    }),
    prisma.legacyCollectionDevice.count({
      where: { enabled: true, deviceId: { notIn: excluded } },
    }),
  ])
  const lastRun = runResultSchema
    .extend({ finishedAt: z.iso.datetime() })
    .safeParse(settings.lastRun)
  let state: CollectionStatus['state'] = 'idle'
  if (settings.requestedAt) state = 'queued'
  if (settings.runId) {
    state = settings.leaseUntil && settings.leaseUntil > new Date() ? 'running' : 'interrupted'
  }
  return {
    state,
    managedDevices,
    enabled: settings.enabled,
    intervalMinutes: settings.intervalMinutes,
    startedAt: settings.startedAt?.toISOString() ?? null,
    nextRunAt: settings.nextRunAt?.toISOString() ?? null,
    lastRun: lastRun.success ? lastRun.data : null,
    arp: settings.arpUpdatedAt
      ? {
          files: settings.arpFileCount,
          entries: settings.arpEntryCount,
          updatedAt: settings.arpUpdatedAt.toISOString(),
        }
      : null,
  }
}

export async function previewDevices(devices: ReturnType<typeof parseDeviceCsv>) {
  const keys = devices.map(({ siteKey, hostnameKey }) => ({ siteKey, hostnameKey }))
  const updated = await prisma.legacyDevice.count({ where: { OR: keys } })
  return {
    added: devices.length - updated,
    updated,
    rows: devices.map(({ site, hostname, managementIp, mode }) => ({
      site,
      hostname,
      managementIp,
      mode,
    })),
  }
}

export async function saveDevices(devices: ReturnType<typeof parseDeviceCsv>) {
  const encrypted = devices.map(({ username, password, ...device }) => ({
    ...device,
    encUsername: encrypt(username),
    encPassword: encrypt(password),
  }))
  await prisma.$transaction(
    async (tx) => {
      await lockSchedule(tx)
      for (const { site, hostname, siteKey, hostnameKey, ...collection } of encrypted) {
        const device = await tx.legacyDevice.upsert({
          where: { siteKey_hostnameKey: { siteKey, hostnameKey } },
          create: {
            site,
            hostname,
            siteKey,
            hostnameKey,
            managementIp: collection.managementIp,
            deviceType: collection.deviceType,
          },
          update: {},
          select: { id: true },
        })
        const [bound] = await tx.$queryRaw<
          { ref: string }[]
        >`SELECT ref FROM collection.enrollment WHERE ref=${device.id} AND service='legacy'`
        if (bound)
          throw new CollectionInputError(
            'Manage this target through Inventory collection settings.',
          )
        await tx.legacyCollectionDevice.upsert({
          where: { deviceId: device.id },
          create: { deviceId: device.id, ...collection },
          update: collection,
        })
      }
    },
    { timeout: 60_000 },
  )
}

export async function saveArp({ lookup, preview }: ReturnType<typeof parseArpFiles>) {
  await prisma.legacyCollectionSettings.update({
    where: SETTINGS,
    data: {
      arpLookup: lookup,
      arpFileCount: preview.files,
      arpEntryCount: preview.entries,
      arpUpdatedAt: new Date(),
    },
  })
}

export async function setDeviceCollection(deviceId: string, enabled: boolean) {
  await prisma.$transaction(async (tx) => {
    await lockSchedule(tx)
    const [bound] = await tx.$queryRaw<
      { ref: string }[]
    >`SELECT ref FROM collection.enrollment WHERE ref=${deviceId} AND service='legacy'`
    if (bound)
      throw new CollectionInputError(
        'Pause or resume this target in Inventory collection settings.',
      )
    const result = await tx.legacyCollectionDevice.updateMany({
      where: { deviceId },
      data: { enabled },
    })
    if (!result.count) throw new CollectionInputError('Import credentials for this device first.')
  })
}

export async function saveCollectionSchedule(enabled: boolean, intervalMinutes: number) {
  await prisma.$transaction(async (tx) => {
    const settings = await lockSchedule(tx)
    const scheduleChanged =
      settings.enabled !== enabled || settings.intervalMinutes !== intervalMinutes
    await tx.legacyCollectionSettings.update({
      where: SETTINGS,
      data: {
        enabled,
        intervalMinutes,
        nextRunAt: enabled
          ? scheduleChanged
            ? nextRun(new Date(), intervalMinutes)
            : settings.nextRunAt
          : null,
      },
    })
  })
}

export async function requestCollection() {
  await prisma.$transaction(async (tx) => {
    const settings = await lockSchedule(tx)
    const now = new Date()
    if (settings.requestedAt || (settings.leaseUntil && settings.leaseUntil > now)) return
    const { excluded } = await dispatch(tx, true)
    const eligible = await tx.legacyCollectionDevice.count({
      where: { enabled: true, deviceId: { notIn: excluded } },
    })
    if (!eligible)
      throw new CollectionInputError('Import or resume a device before running collection.')
    await tx.legacyCollectionSettings.update({ where: SETTINGS, data: { requestedAt: now } })
  })
}

export async function claimCollection() {
  return prisma.$transaction(async (tx) => {
    const settings = await lockSchedule(tx)
    const now = new Date()
    if (settings.leaseUntil && settings.leaseUntil > now) return null
    if (settings.runId) {
      await tx.legacyCollectionSettings.update({
        where: SETTINGS,
        data: {
          runId: null,
          startedAt: null,
          leaseUntil: null,
          nextRunAt: settings.enabled ? nextRun(now, settings.intervalMinutes) : null,
          lastRun: {
            devices: 0,
            published: 0,
            failureCount: 0,
            failures: [],
            interrupted: true,
            finishedAt: now.toISOString(),
          },
        },
      })
      if (!settings.requestedAt) return null
    }
    const scheduleDue = settings.enabled && settings.nextRunAt && settings.nextRunAt <= now
    if (!settings.requestedAt && !scheduleDue) return null

    const { excluded } = await dispatch(tx, true)
    const devices = await tx.legacyCollectionDevice.findMany({
      where: { enabled: true, deviceId: { notIn: excluded } },
      select: {
        managementIp: true,
        deviceType: true,
        mode: true,
        encUsername: true,
        encPassword: true,
        device: { select: { site: true, hostname: true } },
      },
      orderBy: { deviceId: 'asc' },
    })
    if (!devices.length) {
      await tx.legacyCollectionSettings.update({
        where: SETTINGS,
        data: {
          requestedAt: null,
          nextRunAt: settings.enabled ? nextRun(now, settings.intervalMinutes) : null,
        },
      })
      return null
    }
    const { arpLookup } = await tx.legacyCollectionSettings.findUniqueOrThrow({
      where: SETTINGS,
      select: { arpLookup: true },
    })
    const runId = randomUUID()
    await tx.legacyCollectionSettings.update({
      where: SETTINGS,
      data: {
        runId,
        startedAt: now,
        leaseUntil: new Date(now.getTime() + LEASE_MS),
        requestedAt: null,
      },
    })
    return { runId, collectedAt: now.toISOString(), devices, arpLookup }
  })
}

export async function renewCollection(runId: string) {
  const now = new Date()
  const result = await prisma.legacyCollectionSettings.updateMany({
    where: { ...SETTINGS, runId, leaseUntil: { gt: now } },
    data: { leaseUntil: new Date(now.getTime() + LEASE_MS) },
  })
  return result.count === 1
}

export async function finishCollection(runId: string, result: CollectionRunResult) {
  return prisma.$transaction(async (tx) => {
    const settings = await lockSchedule(tx)
    const now = new Date()
    if (settings.runId !== runId || !settings.leaseUntil || settings.leaseUntil <= now) return false
    await tx.legacyCollectionSettings.update({
      where: SETTINGS,
      data: {
        runId: null,
        startedAt: null,
        leaseUntil: null,
        nextRunAt: settings.enabled ? nextRun(now, settings.intervalMinutes) : null,
        lastRun: { ...result, finishedAt: now.toISOString() },
      },
    })
    return true
  })
}
