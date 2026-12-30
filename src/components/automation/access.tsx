'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { IconKey, IconServer } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { INPUT_CLS, LABEL_CLS } from '@/lib/ui-classes'
import { panel, request, type AccessState } from './model'

const url = '/api/automation?feature=access'

export function useAccess(active: boolean) {
  const [data, set] = useState<AccessState>()
  const [error, fail] = useState('')
  const [revision, reload] = useState(0)
  useEffect(() => {
    if (!active) return
    let valid = true
    let timer: ReturnType<typeof setTimeout>
    async function update() {
      try {
        const state: AccessState = await (await request(url)).json()
        if (!valid) return
        set(state)
        fail('')
        if (state.directory.busy) timer = setTimeout(update, 2000)
      } catch (e) {
        if (valid) fail((e as Error).message)
      }
    }
    void update()
    return () => {
      valid = false
      clearTimeout(timer)
    }
  }, [active, revision])
  const send = useCallback(async (body: unknown) => {
    await request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Netroku-Action': 'automation' },
      body: JSON.stringify(body),
    })
    reload((n) => n + 1)
  }, [])
  return { data, error, send }
}

const ACCOUNT_HELP: Record<string, string> = {
  Primary: 'Tried first on every device.',
  Secondary: 'Tried when the primary account is rejected. Optional.',
  Wireless: 'Used for wireless controllers only. Leave blank to use the accounts above.',
}

function Login({ name, username, saved }: { name: string; username: string; saved: boolean }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block">
        <span className={LABEL_CLS}>Username</span>
        <input
          className={INPUT_CLS}
          name={name + '-username'}
          aria-label={name + ' username'}
          defaultValue={username}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <label className="block">
        <span className={LABEL_CLS}>Password</span>
        <input
          className={INPUT_CLS}
          name={name + '-password'}
          aria-label={name + ' password'}
          type="password"
          autoComplete="new-password"
          placeholder={saved ? 'Saved · leave blank to keep' : ''}
        />
      </label>
    </div>
  )
}

export function Accounts({ close }: { close: () => void }) {
  const { data, error: loadError, send } = useAccess(true)
  const [error, fail] = useState('')
  const [pending, wait] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const login = (name: string) => ({
      username: form.get(name + '-username'),
      password: form.get(name + '-password'),
    })
    fail('')
    wait(true)
    try {
      await send({
        action: 'save',
        accounts: Object.fromEntries((data?.accounts ?? []).map(({ key }) => [key, login(key)])),
        telnet: form.has('telnet'),
        hosts: form.get('hosts'),
        dnac: { url: form.get('dnac-url'), ...login('Catalyst Center') },
      })
      close()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  if (!data)
    return (
      <p role={loadError ? 'alert' : 'status'} className="text-sm">
        {loadError || 'Loading accounts…'}
      </p>
    )
  const section = panel + ' space-y-4 p-5'
  const heading = 'flex items-center gap-2 text-sm font-semibold'
  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <div className={section}>
          <h2 className={heading}>
            <IconKey size={18} /> Sign-in accounts
          </h2>
          <p className="text-sm text-muted-foreground">
            Saved once and shared by Branch Audit, Branches &amp; HO, Cutover, Security Advisories
            and WLC Checklist. Passwords are encrypted and never shown again.
          </p>
          {data.accounts.map((account) => (
            <fieldset key={account.key} className="space-y-2 border-t pt-4">
              <legend className="sr-only">{account.key} account</legend>
              <p className="text-sm font-medium">{account.key}</p>
              <p className="text-xs text-muted-foreground">{ACCOUNT_HELP[account.key]}</p>
              <Login name={account.key} username={account.username} saved={account.saved} />
            </fieldset>
          ))}
          <label className="flex items-center gap-2 border-t pt-4 text-sm">
            <input type="checkbox" name="telnet" defaultChecked={data.telnet} />
            Try Telnet when SSH does not work
          </label>
        </div>
        <div className={section}>
          <h2 className={heading}>
            <IconServer size={18} /> Finding devices
          </h2>
          <label className="block">
            <span className={LABEL_CLS}>Switch address range</span>
            <input
              className={INPUT_CLS}
              name="hosts"
              defaultValue={data.hosts}
              placeholder="65-80"
              autoComplete="off"
            />
            <span className="mt-1 block text-xs text-muted-foreground">
              Last octets used by branch switches. Finds switches in the ARP table of a router.
              Leave blank to use CDP only.
            </span>
          </label>
          <fieldset className="space-y-3 border-t pt-4">
            <legend className="sr-only">Catalyst Center</legend>
            <p className="text-sm font-medium">Catalyst Center (DNAC)</p>
            <p className="text-xs text-muted-foreground">
              Optional. Lets you pick devices from its inventory. Only read requests are sent.
            </p>
            <label className="block">
              <span className={LABEL_CLS}>Address</span>
              <input
                className={INPUT_CLS}
                name="dnac-url"
                defaultValue={data.dnac.url}
                placeholder="https://"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <Login name="Catalyst Center" username={data.dnac.username} saved={data.dnac.saved} />
          </fieldset>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" type="button" onClick={close}>
          Cancel
        </Button>
        <Button disabled={pending}>{pending ? 'Saving…' : 'Save accounts'}</Button>
      </div>
    </form>
  )
}
