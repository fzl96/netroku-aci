import type { Metadata } from 'next'
import { LegacyDevicesShell } from '@/components/legacy/devices/devices-shell'
import { parseLegacyDevicePageParams } from '@/lib/legacy/devices/params'
import { getSession } from '@/lib/auth'

export const metadata: Metadata = {
  title: 'Legacy Devices',
  description: 'Legacy network-device inventory and collection freshness.',
}

export default async function Page({ searchParams }: PageProps<'/legacy/devices'>) {
  const session = await getSession()
  return (
    <LegacyDevicesShell
      paramsPromise={searchParams.then(parseLegacyDevicePageParams)}
      canManage={session?.user.role === 'admin'}
    />
  )
}
