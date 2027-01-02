// Each slot has a stable form prefix so removing a stack member never shifts
// another member's serial, placement or lifecycle onto different hardware.
export function registrationFromForm(form: FormData) {
  const get = (key: string) => String(form.get(key) ?? '').trim()
  const mode = get('mode')
  function hardware(slot: string) {
    const prefix = slot + '.'
    const existing = get(prefix + 'existing')
    if (existing) return existing
    const fields = Object.fromEntries(
      [...form.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => [k.slice(prefix.length), get(k)]),
    )
    const position = fields.rack && fields.position ? Number(fields.position) : null
    return { ...fields, position }
  }
  if (mode === 'spare') return { mode, hardware: hardware('spare') }
  const device = {
    name: get('name'),
    ip: get('ip') || null,
    ...(get('zone') ? { zone: get('zone') } : {}),
    platform: get('platform'),
    status: get('status'),
  }
  if (mode === 'unidentified')
    return { mode, device: { ...device, kind: get('kind'), site: get('site') } }
  if (mode === 'stack') {
    const members = form
      .getAll('slot')
      .map((key) => ({ member: Number(get('member-' + key)), hardware: hardware(String(key)) }))
    return { mode, device, members }
  }
  return { mode, device, hardware: hardware(get('slot') || '1') }
}
