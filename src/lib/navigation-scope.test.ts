import { describe, expect, it } from 'bun:test'
import {
  explicitScopeForPath,
  resolveNavigationScope,
  targetPathForScope,
} from './navigation-scope'

describe('explicitScopeForPath', () => {
  it('pins legacy and ACI routes and leaves shared routes unpinned', () => {
    expect(explicitScopeForPath('/legacy/devices')).toBe('legacy')
    expect(explicitScopeForPath('/nodes')).toBe('aci')
    expect(explicitScopeForPath('/scheduler')).toBe('aci')
    expect(explicitScopeForPath('/dashboard')).toBeNull()
    expect(explicitScopeForPath('/backups')).toBeNull()
    expect(explicitScopeForPath('/inventory')).toBe('inventory')
    expect(explicitScopeForPath('/inventory/devices/abc')).toBe('inventory')
  })
})

describe('resolveNavigationScope', () => {
  it('pins the inventory workspace', () => {
    expect(resolveNavigationScope('/inventory/devices', 'legacy')).toBe('inventory')
    expect(resolveNavigationScope('/inventory/racks', 'aci')).toBe('inventory')
    expect(resolveNavigationScope('/inventory-internal', 'legacy')).toBe('aci')
  })

  it('uses exact legacy path segments instead of prefix lookalikes', () => {
    expect(resolveNavigationScope('/legacy/interfaces', 'aci')).toBe('legacy')
    expect(resolveNavigationScope('/legacy', 'aci')).toBe('legacy')
    expect(resolveNavigationScope('/legacy-internal')).toBe('aci')
  })

  it('forces ACI on existing ACI infrastructure and workflow routes', () => {
    expect(resolveNavigationScope('/nodes', 'legacy')).toBe('aci')
    expect(resolveNavigationScope('/bridge-domains/l2/deploy', 'legacy')).toBe('aci')
  })

  it('uses the cookie on shared routes and otherwise defaults to ACI', () => {
    expect(resolveNavigationScope('/dashboard', 'legacy')).toBe('legacy')
    expect(resolveNavigationScope('/settings', 'aci')).toBe('aci')
    expect(resolveNavigationScope('/docs')).toBe('aci')
  })
})

describe('targetPathForScope', () => {
  it('opens Automation from shared pages and keeps it across shared navigation', () => {
    expect(targetPathForScope('/dashboard', 'automation')).toBe('/automation/backup')
    expect(targetPathForScope('/legacy/devices', 'automation')).toBe('/automation/backup')
    expect(resolveNavigationScope('/automation/branch-template', 'legacy')).toBe('automation')
    expect(resolveNavigationScope('/inventory', 'automation')).toBe('inventory')
    expect(resolveNavigationScope('/automation-other', 'automation')).toBe('aci')
    expect(targetPathForScope('/automation/backup', 'legacy')).toBe('/legacy/devices')
    expect(targetPathForScope('/automation/backup', 'aci')).toBe('/apic-hosts')
  })

  it('cross-navigates matching infrastructure pages', () => {
    expect(targetPathForScope('/endpoints', 'legacy')).toBe('/legacy/endpoints')
    expect(targetPathForScope('/interface-health', 'legacy')).toBe('/legacy/interfaces')
    expect(targetPathForScope('/nodes', 'legacy')).toBe('/legacy/devices')
    expect(targetPathForScope('/apic-hosts', 'legacy')).toBe('/legacy/devices')
    expect(targetPathForScope('/legacy/endpoints', 'aci')).toBe('/endpoints')
    expect(targetPathForScope('/legacy/interfaces', 'aci')).toBe('/interface-health')
    expect(targetPathForScope('/legacy/devices', 'aci')).toBe('/apic-hosts')
  })

  it('keeps shared routes and applies documented fallbacks', () => {
    expect(targetPathForScope('/settings', 'legacy')).toBe('/settings')
    expect(targetPathForScope('/inventory/devices', 'legacy')).toBe('/legacy/devices')
    expect(targetPathForScope('/dashboard', 'inventory')).toBe('/inventory')
    expect(resolveNavigationScope('/backups', 'inventory')).toBe('inventory')
    expect(targetPathForScope('/legacy/health', 'aci')).toBe('/apic-hosts')
    expect(targetPathForScope('/epgs', 'legacy')).toBe('/legacy/devices')
  })

  it('keeps the current path when selecting its existing scope', () => {
    expect(targetPathForScope('/legacy/interfaces/details', 'legacy')).toBe(
      '/legacy/interfaces/details',
    )
    expect(targetPathForScope('/nodes', 'aci')).toBe('/nodes')
  })
})
