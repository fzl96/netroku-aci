import { expect, test } from 'bun:test'
import { readBarcodeTexts, serialsInText, skew } from './label'

test('text recognition mistakes are corrected by position', () => {
  expect(serialsInText('SN: FOC24O1A0B1\nPID C1111-8P')).toEqual(['FOC2401A0B1'])
  expect(serialsInText('SERIAL F0C2401A0B1')).toEqual(['FOC2401A0B1'])
  expect(serialsInText('Made in Example 2024')).toEqual([])
})

test('barcode prefixes separate models from serial numbers', () => {
  const texts = ['1PC9300-48T=', 'SFOC2401A0B1', 'ISR4321/K9', '00:00:5E:00:53:01']
  expect(readBarcodeTexts(texts, ['ISR4321/K9'])).toEqual({
    serials: ['FOC2401A0B1'],
    models: ['C9300-48T', 'ISR4321/K9'],
  })
})

test('the lean of a striped label is found', () => {
  const size = 200
  for (const lean of [0, 12, -20]) {
    const data = new Uint8ClampedArray(size * size * 4)
    const angle = (lean * Math.PI) / 180
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const across = x * Math.cos(angle) + y * Math.sin(angle)
        // Soft edges, like a photo.
        const gray = 127 + 127 * Math.sin((across * Math.PI) / 6)
        data.fill(gray, (y * size + x) * 4, (y * size + x) * 4 + 4)
      }
    expect(Math.abs(skew(data, size, size) + lean)).toBeLessThanOrEqual(2)
  }
})
