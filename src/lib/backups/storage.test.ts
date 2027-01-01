import { test, expect } from 'bun:test'
import { normalize, seal, open } from './storage'
test('authenticated content preserves empty sections and rejects altered bytes and contexts', async () => {
  const version = process.env.BACKUP_KEY_VERSION
  const old = process.env.BACKUP_KEY_250
  try {
    process.env.BACKUP_KEY_250 = '34'.repeat(32)
    process.env.BACKUP_KEY_VERSION = '250'
    const blob = await seal(Buffer.alloc(0), 'a')
    process.env.BACKUP_KEY_VERSION = '251'
    expect((await open(blob, 'a')).length).toBe(0)
    await expect(open(blob, 'b')).rejects.toThrow()
    blob[blob.length - 1] ^= 1
    await expect(open(blob, 'a')).rejects.toThrow()
  } finally {
    if (version === undefined) delete process.env.BACKUP_KEY_VERSION
    else process.env.BACKUP_KEY_VERSION = version
    if (old === undefined) delete process.env.BACKUP_KEY_250
    else process.env.BACKUP_KEY_250 = old
  }
})
test('configuration comparisons ignore only selected volatile headers', () => {
  expect(
    normalize('!Time: 13:45\r\nhostname demo\r\n! Last configuration change at 13:45\r\nend'),
  ).toEqual('hostname demo\nend')
  expect(normalize('! custom\ninterface Ethernet1', ['! custom'])).toEqual('interface Ethernet1')
})
