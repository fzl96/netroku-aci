'use client'

import dynamic from 'next/dynamic'
import { useState } from 'react'
import { toast } from 'sonner'
import { IconKey, IconShieldCheck, IconUser } from '@tabler/icons-react'
import { authClient } from '@/lib/auth-client'
import { INPUT_CLS } from '@/lib/ui-classes'

const Integrations = dynamic(() => import('./mcp/panel'))

export function SettingsClient({ username, role }: { username: string; role: 'admin' | 'member' }) {
  const [integrations, setIntegrations] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [pending, setPending] = useState(false)

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (newPassword !== confirmPassword) {
      toast.error('New password and confirmation do not match')
      return
    }

    setPending(true)
    const { error } = await authClient.changePassword({
      currentPassword,
      newPassword,
      revokeOtherSessions: true,
    })
    setPending(false)

    if (error) {
      toast.error(error.message ?? 'Failed to change password')
      return
    }

    setCurrentPassword('')
    setNewPassword('')
    setConfirmPassword('')
    toast.success('Password changed')
  }

  return (
    <div className="space-y-6 px-8 py-6">
      {role === 'admin' && (
        <nav className="flex gap-5 border-b border-border text-sm">
          {['Account', 'Integrations'].map((name, i) => (
            <button
              key={name}
              aria-pressed={integrations === Boolean(i)}
              onClick={() => setIntegrations(Boolean(i))}
              className="border-b-2 border-transparent pb-3 text-subtle aria-pressed:border-primary aria-pressed:text-foreground"
            >
              {name}
            </button>
          ))}
        </nav>
      )}
      {role === 'admin' && integrations ? (
        <Integrations />
      ) : (
        <>
          <div className="grid max-w-3xl grid-cols-2 gap-4">
            <div className="animate-fade-up rounded-xl border border-border bg-card px-5 py-4">
              <p className="text-[11px] text-subtle">Signed In As</p>
              <div className="mt-2 flex items-center gap-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-muted">
                  <IconUser size={14} stroke={1.75} className="text-muted-foreground" />
                </div>
                <p className="text-sm font-medium text-foreground">{username}</p>
              </div>
            </div>
            <div className="animate-fade-up rounded-xl border border-border bg-card px-5 py-4">
              <p className="text-[11px] text-subtle">Role</p>
              <div className="mt-2 flex items-center gap-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-muted">
                  <IconShieldCheck size={14} stroke={1.75} className="text-muted-foreground" />
                </div>
                <p className="text-sm font-medium text-foreground capitalize">{role}</p>
              </div>
            </div>
          </div>

          <section className="animate-fade-up max-w-3xl overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
            <div className="flex items-center gap-2 border-b border-border px-5 py-4">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-muted">
                <IconKey size={15} stroke={1.75} className="text-muted-foreground" />
              </div>
              <div>
                <h2 className="font-serif text-base font-semibold text-foreground">
                  Change Password
                </h2>
                <p className="mt-0.5 text-xs text-subtle">
                  Update the password used to sign in to this app.
                </p>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4 px-5 py-5">
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                Current Password
                <input
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  type="password"
                  className={INPUT_CLS}
                  required
                  autoComplete="current-password"
                />
              </label>

              <div className="grid gap-4 md:grid-cols-2">
                <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                  New Password
                  <input
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    type="password"
                    className={INPUT_CLS}
                    minLength={8}
                    required
                    autoComplete="new-password"
                  />
                </label>

                <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                  Confirm New Password
                  <input
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    type="password"
                    className={INPUT_CLS}
                    minLength={8}
                    required
                    autoComplete="new-password"
                  />
                </label>
              </div>

              <div className="flex justify-end border-t border-border pt-4">
                <button
                  type="submit"
                  disabled={pending}
                  className="rounded-lg bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {pending ? 'Saving...' : 'Change Password'}
                </button>
              </div>
            </form>
          </section>
        </>
      )}
    </div>
  )
}
