import { describe, expect, it } from 'bun:test'
import { changeSchema, SOURCE_URL, translate } from './change'
import { buildWarehouseUrl, parseWarehouseParams } from './params'
import {
  filterUnits,
  OUT_REASONS,
  parseSerials,
  parseStock,
  recentlyAdded,
  similarUnits,
  stockCsv,
  type StockFilter,
} from './stock'

const NOW = 1_800_000_000
const source = {
  items: [
    {
      id: 1,
      sn: 'abc1234a1b2',
      model: 'C9300-48P',
      loc: 'a',
      status: 'in',
      flags: [{ t: 'dup', m: 'SN sama dengan C9300-48P (baru)' }],
    },
    { id: 2, sn: 'ABC1234A1B2', model: 'C9300-48P', loc: 'b', status: 'in', note: '=1+1' },
    { id: 3, sn: 'ABC1234A1B3', model: 'C1111-8P', loc: 'a', status: 'out' },
    { id: 4, sn: 'ABC0', model: 'PWR', loc: 'x1', status: 'in', flags: [{ t: 'len', m: '' }] },
  ],
  models: [
    { name: 'C9300-48P', kind: 'Switch' },
    { name: 'C1111-8P', kind: 'Router' },
    { name: 'PWR', kind: 'Modul & power' },
  ],
  kinds: ['Router', 'Switch', 'Access point', 'Modul & power'],
  locations: [
    { key: 'a', code: 'A', name: 'Rack A', color: '#ffee00', user: 'person@example.com' },
    { key: 'b', code: 'B', name: 'Rack B', color: 'url(x)' },
    { key: 'x1', code: '?', name: 'Unknown', color: '#999999' },
  ],
  moves: [
    {
      batch: 'b2',
      ts: NOW - 60,
      action: 'add',
      who: 'East / person@example.com',
      items: [{ id: 2, sn: 'ABC1234A1B2', model: 'C9300-48P', loc: 'b', from: null }],
    },
    {
      batch: 'b1',
      ts: NOW - 40 * 86400,
      action: 'out',
      reason: 'Dipasang di site',
      dest: 'East',
      who: 'netroku admin',
      items: [
        {
          id: 3,
          sn: 'ABC1234A1B3',
          model: 'C1111-8P',
          loc: 'a',
          from: { sn: 'ABC1234A1B3', model: 'C1111-8P', loc: 'a' },
        },
      ],
    },
  ],
  sheet: 'https://example.com/private-sheet',
  me: 'person@example.com',
}

describe('warehouse stock', () => {
  const stock = parseStock(source)
  const recent = recentlyAdded(stock.moves, NOW * 1000)
  const find = (filter: Partial<StockFilter>) =>
    filterUnits(
      stock,
      { query: '', location: '', kind: '', only: '', out: false, ...filter },
      recent,
    ).map(({ id }) => id)

  it('drops email addresses and the sheet address', () => {
    const text = JSON.stringify(stock)
    expect(text).not.toContain('@')
    expect(text).not.toContain('private-sheet')
    expect(stock.moves.map(({ who }) => who)).toEqual(['East', 'netroku admin'])
  })
  it('uses the interface language and safe colours', () => {
    expect(stock.kinds).toEqual(['Router', 'Switch', 'Access point', 'Modules and power'])
    expect(stock.moves[1].reason).toBe('Installed at a site')
    expect(stock.locations.map(({ color, listed }) => [color, listed])).toEqual([
      ['#ffee00', true],
      ['', true],
      ['#999999', false],
    ])
    expect(stock.units[3].flags[0].text).toContain('4 characters')
  })
  it('filters units', () => {
    expect(find({})).toEqual([1, 2, 4])
    expect(find({ query: 'switch =1+1' })).toEqual([2])
    expect(find({ location: 'a' })).toEqual([1])
    expect(find({ kind: 'Modules and power' })).toEqual([4])
    expect(find({ only: 'check' })).toEqual([1, 4])
    expect(find({ only: 'duplicate' })).toEqual([1])
    expect(find({ only: 'recent' })).toEqual([2])
    expect(find({ out: true })).toEqual([3])
  })
  it('rejects a source error instead of showing an empty warehouse', () => {
    expect(() => parseStock({ _fail: 'token rejected', code: 401 })).toThrow()
  })
  it('reads pasted serials and warns about similar ones', () => {
    expect(parseSerials('abc1234a1b2, ABC1234A1B2\nx  ABC1234A1B9')).toEqual({
      serials: ['ABC1234A1B2', 'ABC1234A1B9'],
      invalid: ['X'],
    })
    // B and 8 are easy to misread.
    expect(similarUnits(stock.units, ['ABC1234A182']).map(({ id }) => id)).toEqual([1, 2])
    expect(similarUnits(stock.units, ['ABC1234A1B2'], 1).map(({ id }) => id)).toEqual([2])
    expect(similarUnits(stock.units, ['ABC1234A1B3'])).toEqual([])
  })
  it('exports cells that a spreadsheet cannot run', () => {
    expect(stockCsv(stock, [stock.units[1]])).toContain('"\'=1+1"')
  })
  it('round trips params', () => {
    const params = parseWarehouseParams({ query: ' c93 ', view: 'out' })
    expect(buildWarehouseUrl(params)).toBe('/inventory/warehouse?view=out&query=c93')
    expect(parseWarehouseParams({ view: 'constructor' })).toEqual({ view: 'rack', query: '' })
  })
})

describe('warehouse changes', () => {
  it('accepts only an Apps Script web app address', () => {
    const id = 'A'.repeat(40)
    expect(SOURCE_URL.test(`https://script.google.com/macros/s/${id}/exec`)).toBe(true)
    for (const url of [
      `http://script.google.com/macros/s/${id}/exec`,
      `https://script.google.com.example.com/macros/s/${id}/exec`,
      `https://script.google.com/macros/s/${id}/exec?x=1`,
      `https://script.google.com/macros/s/${id}/dev`,
      'http://127.0.0.1/',
    ])
      expect(SOURCE_URL.test(url)).toBe(false)
  })
  it('checks a change before it is sent', () => {
    const out = { action: 'out', ids: [1], reason: 'RMA' }
    expect(changeSchema.safeParse(out).success).toBe(false)
    expect(changeSchema.safeParse({ ...out, dest: 'East' }).success).toBe(true)
    expect(changeSchema.safeParse({ ...out, reason: 'Rusak / dibuang' }).success).toBe(true)
    expect(changeSchema.safeParse({ ...out, reason: 'other', dest: 'East' }).success).toBe(false)
    expect(changeSchema.safeParse({ action: 'site', items: [] }).success).toBe(false)
    expect(
      changeSchema.parse({ action: 'add', model: 'C9300', sns: [' abc1234 '], loc: 'a' }),
    ).toMatchObject({ sns: ['ABC1234'], note: '' })
  })
  it('translates known answers and keeps the rest', () => {
    expect(translate('Rack A masih berisi 3 unit. Pindahkan unitnya dulu.')).toBe(
      'Rack A still holds 3 units. Move them first.',
    )
    expect(translate('ABC1234 sudah ada: C9300, Rack A')).toBe(
      'ABC1234 is already in stock: C9300, Rack A',
    )
    expect(translate('Something new')).toBe('Something new')
    expect(Object.keys(OUT_REASONS)).toHaveLength(6)
  })
})
