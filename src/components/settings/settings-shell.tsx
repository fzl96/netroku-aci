import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { SettingsClient } from './settings-client'
import { SettingsContentSkeleton } from './settings-skeleton'

async function SettingsContent() {
  const session = await getSession()
  if (!session) redirect('/signin')

  return (
    <SettingsClient
      username={session.user.username ?? session.user.name}
      role={session.user.role === 'admin' ? 'admin' : 'member'}
    />
  )
}

export function SettingsShell() {
  return (
    <div className="min-h-full bg-background">
      <div className="z-10 border-b border-border bg-background/90 backdrop-blur-sm md:sticky md:top-0">
        <div className="flex h-16 items-center justify-between px-8">
          <div>
            <h1 className="font-serif text-[18px] font-semibold text-foreground">Settings</h1>
            <p className="mt-0.5 text-xs text-subtle">Account preferences and integrations</p>
          </div>
        </div>
      </div>
      <Suspense fallback={<SettingsContentSkeleton />}>
        <SettingsContent />
      </Suspense>
    </div>
  )
}
