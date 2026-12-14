import { expect, test } from 'vitest'
import { decide } from '../../scripts/npm-version-gate'

test('decides publish, skip, or refuse from npm packument state and time tombstones', () => {
  expect(decide(null, '0.1.0').action).toBe('publish')
  expect(decide({ versions: { '0.1.0': {} }, time: { '0.1.0': '2026-12-14T00:00:00Z' } }, '0.1.0').action).toBe('skip')
  expect(decide({ versions: {}, time: { '0.1.0': '2026-12-14T00:00:00Z' } }, '0.1.0')).toEqual({
    action: 'refuse',
    reason: '0.1.0 was published on 2026-12-14T00:00:00Z and unpublished. npm reserves the version forever; bump version first.',
  })
  expect(decide({ versions: { '0.1.0': {} }, time: { '0.1.0': '2026-12-14T00:00:00Z' } }, '0.1.1').action).toBe('publish')
})
