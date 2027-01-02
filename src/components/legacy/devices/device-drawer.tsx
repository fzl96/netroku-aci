'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import type { LegacyDeviceRow } from '@/lib/legacy/devices/query'
import { COLLECTION_MODES } from '@/lib/legacy/collection/contract'
import { requestLegacyCollection } from './collection-request'

function display(value: string | null): string {
  return value || 'Not reported'
}

function date(value: string | null): string {
  return value ? new Date(value).toLocaleString() : 'Never collected'
}

export function LegacyDeviceDrawer({
  device,
  canManage,
  onClose,
}: {
  device: LegacyDeviceRow | null
  canManage: boolean
  onClose: () => void
}) {
  const details = device
    ? [
        ['Site', device.site],
        ['Management IP', device.managementIp],
        ['Device type', device.deviceType],
        ['Vendor', display(device.vendor)],
        ['Model', display(device.model)],
        ['Serial number', display(device.serialNumber)],
        ['Software version', display(device.softwareVersion)],
        ['Location', display(device.location)],
        ['First seen', date(device.firstSeenAt)],
        ['Last seen', date(device.lastSeenAt)],
        ['Health collected', date(device.lastHealthSyncAt)],
        ['Interfaces collected', date(device.lastInterfaceSyncAt)],
        ['Endpoints collected', date(device.lastEndpointSyncAt)],
        [
          'Collection mode',
          device.collection ? COLLECTION_MODES[device.collection.mode] : 'Unmanaged',
        ],
      ]
    : []

  return (
    <Sheet
      open={Boolean(device)}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-md">
        <SheetHeader className="border-b border-border">
          <SheetTitle className="font-serif">{device?.hostname ?? 'Device details'}</SheetTitle>
          <SheetDescription>Collected legacy inventory and feature freshness</SheetDescription>
        </SheetHeader>
        <dl className="divide-y divide-border px-4">
          {details.map(([label, value]) => (
            <div key={label} className="grid grid-cols-[130px_1fr] gap-4 py-3">
              <dt className="text-[11px] font-semibold tracking-wide text-faint uppercase">
                {label}
              </dt>
              <dd className="text-xs break-words text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
        {device && (
          <Link
            className="mx-4 text-sm font-medium text-primary hover:underline"
            href={
              device.managed
                ? '/inventory/managed/' + device.managed
                : '/inventory/discovered?view=live&q=' + encodeURIComponent(device.hostname)
            }
          >
            {device.managed ? 'Open managed device' : 'Review Inventory matches'} →
          </Link>
        )}
        {canManage && device?.managed && (
          <Link
            href={'/inventory/collection?device=' + encodeURIComponent(device.managed)}
            className="mx-4 text-sm font-medium text-primary hover:underline"
          >
            {device.enrolled ? 'Manage collection' : 'Enroll from Inventory'} →
          </Link>
        )}
        {canManage && device?.collection && !device.enrolled && (
          <DeviceCollectionToggle
            key={`${device.id}:${device.collection.enabled}`}
            deviceId={device.id}
            enabled={device.collection.enabled}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

function DeviceCollectionToggle({ deviceId, enabled }: { deviceId: string; enabled: boolean }) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [current, setCurrent] = useState<boolean | null>(null)
  const collecting = current ?? enabled

  async function toggle() {
    setPending(true)
    setError('')
    try {
      await requestLegacyCollection({ action: 'device', deviceId, enabled: !collecting })
      setCurrent(!collecting)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update device collection.')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="space-y-2 px-4 pb-4">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => void toggle()}>
        {collecting ? 'Pause collection' : 'Resume collection'}
      </Button>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
