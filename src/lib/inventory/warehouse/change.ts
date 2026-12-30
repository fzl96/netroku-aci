import { z } from 'zod'
import { DISPOSED, OUT_REASONS, SERIAL, type OutReason } from './stock'

export const SOURCE_URL = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,120}\/exec$/

const serial = z
  .string()
  .transform((value) => value.trim().toUpperCase())
  .refine((value) => SERIAL.test(value), 'Use 5 to 32 letters and digits for a serial number')
const location = z.string().min(1, 'Choose a location').max(60)
const model = z.string().trim().min(3, 'Enter a model').max(60)
const note = z.string().trim().max(300).default('')
const ids = z.array(z.number().int()).min(1, 'Select at least one unit').max(200)
const reason = z.enum(Object.keys(OUT_REASONS) as [OutReason, ...OutReason[]], {
  error: 'Choose a reason',
})

/** Every change Netroku can ask for. The source checks each one again. */
export const changeSchema = z
  .discriminatedUnion('action', [
    z.object({
      action: z.literal('add'),
      model,
      sns: z.array(serial).min(1, 'Enter at least one serial number').max(200),
      loc: location,
      note,
    }),
    z.object({
      action: z.literal('out'),
      ids,
      reason,
      dest: z.string().trim().max(80).default(''),
      note,
    }),
    z.object({ action: z.literal('move'), ids, loc: location, note }),
    z.object({ action: z.literal('return'), ids, loc: location, note }),
    z.object({
      action: z.literal('edit'),
      id: z.number().int(),
      sn: serial,
      model,
      loc: location,
      note,
    }),
    z.object({ action: z.literal('undo'), batch: z.string().regex(/^[\w-]{1,20}$/) }),
    z.object({
      action: z.literal('addloc'),
      name: z.string().trim().min(2, 'Enter a location name').max(40),
      code: z.string().trim().max(4).default(''),
    }),
    z.object({ action: z.literal('delloc'), key: z.string().min(1).max(60) }),
  ])
  .refine(
    (change) => change.action !== 'out' || change.reason === DISPOSED || !!change.dest,
    'Enter a destination or recipient',
  )
export type StockChange = z.input<typeof changeSchema>

const PHRASES: [RegExp, string][] = [
  [/^Sebagian unit sudah berubah/, 'Some units have changed. Refresh and select them again.'],
  [/^Model tidak ada di daftar/, 'This model is not in the list.'],
  [/^Isi model/, 'Enter a model such as C9300-48T-A.'],
  [/^Unit sudah berada di lokasi itu/, 'The units are already at that location.'],
  [/^Belum ada yang diubah/, 'Nothing was changed.'],
  [/^Pilih lokasi/, 'Choose a location.'],
  [/^Dua unit terpilih punya SN yang sama/, 'Two selected units have the same serial number.'],
  [/^Perubahan ini tidak ada atau sudah dibatalkan/, 'This change was already undone.'],
  [/^(.+) sudah berubah lagi setelah itu/, '$1 changed again later. Undo the newer change first.'],
  [
    /^Lokasi asal (.+) sudah dihapus/,
    'The previous location of $1 was removed. Add it again first.',
  ],
  [/^Lokasi tidak ada atau sudah dihapus/, 'This location was already removed.'],
  [/^(.+) masih berisi (\d+) unit/, '$1 still holds $2 units. Move them first.'],
  [/^Minimal harus ada satu lokasi/, 'Keep at least one location.'],
  [/^Lokasi “(.+)” sudah ada/, '$1 already exists.'],
  [/^Kode (\S+) sudah dipakai/, 'Code $1 is already used.'],
  [/^Baca foto dengan AI belum aktif/, 'Reading photos is not enabled on the stock source.'],
  [/^Foto tidak valid/, 'This photo cannot be read.'],
  [/^AI gagal membaca foto/, 'The photo could not be read. Try again or type the serial number.'],
  [/^Jawaban AI tidak bisa dibaca/, 'The photo could not be read. Take it closer to the label.'],
  [/^(\S+) sudah ada: (.+)$/, '$1 is already in stock: $2'],
  [/^(\S+) mirip (.+)$/, '$1 looks like $2'],
]

/** The source answers in Indonesian. Known answers get the interface language. */
export function translate(message: string): string {
  const text = message.trim().slice(0, 300)
  for (const [pattern, reply] of PHRASES) {
    const match = pattern.exec(text)
    if (match) return reply.replace(/\$(\d)/g, (_, index) => match[Number(index)] ?? '')
  }
  return text
}
