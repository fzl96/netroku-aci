/** Reads a photographed device label in the browser: barcodes first, then printed text. */

export type Label = { serials: string[]; models: string[] }

const SERIAL = /\b[A-Z]{3}\d{4}[A-Z0-9]{4}\b/g
const TO_DIGIT: Record<string, string> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  Z: '2',
  S: '5',
  B: '8',
  G: '6',
}
const TO_LETTER: Record<string, string> = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 8: 'B', 6: 'G' }

/** Serial numbers in recognized text. Look-alike characters are corrected by position. */
export function serialsInText(text: string) {
  const found = new Set<string>()
  for (const word of text
    .toUpperCase()
    .replaceAll('|', 'I')
    .split(/[^A-Z0-9]+/)) {
    for (const value of [word, word.replace(/^(?:SERIAL(?:NO|NUMBER)?|SN|S)/, '')]) {
      if (value.length !== 11) continue
      const letters = [...value.slice(0, 3)].map((c) => TO_LETTER[c] ?? c).join('')
      const digits = [...value.slice(3, 7)].map((c) => TO_DIGIT[c] ?? c).join('')
      const serial = letters + digits + value.slice(7)
      if (/^[A-Z]{3}\d{4}[A-Z0-9]{4}$/.test(serial)) found.add(serial)
    }
  }
  return [...found]
}

/** Cisco labels mark a product number with 1P or 30P and a serial number with S. */
export function readBarcodeTexts(texts: string[], known: string[]): Label {
  const names = new Set(known)
  const serials = new Set<string>()
  const models = new Set<string>()
  for (const raw of texts) {
    const text = raw.toUpperCase().trim()
    const plain = text.replace(/=$/, '')
    const product = text.match(/^(?:1P|30P)([A-Z0-9][A-Z0-9/.+-]{2,}?)=?$/)
    if (product) models.add(product[1])
    else if (names.has(plain)) models.add(plain)
    else
      for (const serial of text.replace(/^S(?=[A-Z]{3}\d{4}[A-Z0-9]{4}$)/, '').match(SERIAL) ?? [])
        serials.add(serial)
  }
  return { serials: [...serials], models: [...models] }
}

/** Degrees to turn a photo so that its label is straight, from its strongest edges. */
export function skew(pixels: Uint8ClampedArray, width: number, height: number) {
  const gray = new Float32Array(width * height)
  for (let i = 0; i < gray.length; i++)
    gray[i] = pixels[i * 4] * 0.299 + pixels[i * 4 + 1] * 0.587 + pixels[i * 4 + 2] * 0.114
  const bins = new Float64Array(180)
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x
      const [a, b, c] = [gray[i - width - 1], gray[i - width], gray[i - width + 1]]
      const [d, e] = [gray[i - 1], gray[i + 1]]
      const [f, g, h] = [gray[i + width - 1], gray[i + width], gray[i + width + 1]]
      const dx = c + 2 * e + h - a - 2 * d - f
      const dy = f + 2 * g + h - a - 2 * b - c
      const strength = dx * dx + dy * dy
      if (strength < 40000) continue // Ignore the texture of the case.
      const angle = Math.round((Math.atan2(dy, dx) * 180) / Math.PI)
      bins[(angle + 180) % 180] += Math.sqrt(strength)
    }
  let best = 0
  let most = -1
  for (let angle = 0; angle < 180; angle++) {
    let sum = 0
    for (let near = -2; near <= 2; near++) sum += bins[(angle + near + 180) % 180]
    if (sum > most) [most, best] = [sum, angle]
  }
  let turn = best > 90 ? best - 180 : best
  if (turn > 45) turn -= 90
  else if (turn < -45) turn += 90
  return -turn || 0
}

function draw(image: CanvasImageSource, width: number, height: number, filter = 'none') {
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width)
  canvas.height = Math.round(height)
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.filter = filter
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

function pixels(canvas: HTMLCanvasElement) {
  return canvas
    .getContext('2d', { willReadFrequently: true })!
    .getImageData(0, 0, canvas.width, canvas.height)
}

function rotate(source: HTMLCanvasElement, degrees: number) {
  if (!degrees) return source
  const angle = (degrees * Math.PI) / 180
  const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))]
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(source.width * cos + source.height * sin)
  canvas.height = Math.round(source.width * sin + source.height * cos)
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.translate(canvas.width / 2, canvas.height / 2)
  context.rotate(angle)
  context.drawImage(source, -source.width / 2, -source.height / 2)
  return canvas
}

function limit<T>(work: Promise<T>, seconds: number) {
  return Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Timed out')), seconds * 1000),
    ),
  ])
}

async function fromBarcodes(photo: HTMLCanvasElement, turn: number, known: string[]) {
  const { prepareZXingModule, readBarcodes } = await import('zxing-wasm/reader')
  prepareZXingModule({
    overrides: {
      // Served by Netroku itself, so reading a label needs no other site.
      locateFile: (path: string, prefix: string) =>
        path.endsWith('.wasm')
          ? new URL('zxing-wasm/reader/zxing_reader.wasm', import.meta.url).href
          : prefix + path,
    },
  })
  const started = Date.now()
  // A barcode that leans more than about ten degrees is only read after turning the photo.
  const upright = Math.abs(turn) > 30 ? [turn > 0 ? turn - 90 : turn + 90] : []
  const tries = [turn, 0, ...upright, turn - 4, turn + 4, -10, 10, -20, 20, -30, 30]
  let found: Label = { serials: [], models: [] }
  for (const angle of new Set(tries)) {
    const codes = await limit(
      readBarcodes(pixels(rotate(photo, angle)), { tryHarder: true, maxNumberOfSymbols: 40 }),
      20,
    )
    found = readBarcodeTexts(
      codes.map(({ text }) => text),
      known,
    )
    if (found.serials.length || Date.now() - started > 12_000) break
  }
  return found
}

async function fromText(photo: HTMLCanvasElement, turn: number): Promise<Label> {
  const { createWorker } = await import('tesseract.js')
  const worker = await limit(createWorker('eng'), 60)
  try {
    for (const angle of new Set([turn, 0])) {
      const { data } = await limit(worker.recognize(rotate(photo, angle)), 40)
      const serials = serialsInText(data.text)
      if (serials.length) return { serials, models: [] }
    }
  } finally {
    void worker.terminate()
  }
  return { serials: [], models: [] }
}

/** What the browser can read by itself. No serial numbers means that AI should try. */
export async function readLabelLocally(
  file: File,
  known: string[],
  say: (text: string) => void,
): Promise<Label> {
  const image = await createImageBitmap(file)
  const size = Math.max(image.width, image.height)
  const scaled = (side: number, grow = 1, filter?: string) => {
    const scale = Math.min(grow, side / size)
    return draw(image, image.width * scale, image.height * scale, filter)
  }
  try {
    const { data, width, height } = pixels(scaled(800))
    const turn = Math.round(skew(data, width, height))
    say('Reading the barcode…')
    const codes = await fromBarcodes(scaled(2400), turn, known).catch(() => null)
    if (codes?.serials.length) return codes
    say('No barcode found. Reading the text…')
    const text = await fromText(scaled(2000, 2, 'grayscale(1) contrast(1.4)'), turn).catch(
      () => null,
    )
    return { serials: text?.serials ?? [], models: codes?.models ?? [] }
  } finally {
    image.close()
  }
}
