import { expect, it } from 'vite-plus/test'
import { virtualGridRange } from '../../../src/chat/virtual-grid'

it('handles zero items and small lists without negative offsets or out-of-range slices', () => {
  expect(virtualGridRange({ width: 280, height: 200, scrollTop: 0, total: 0 })).toEqual({
    cols: 7, totalRows: 0, totalHeight: 0, startIndex: 0, endIndex: 0, offsetTop: 0,
  })
  const small = virtualGridRange({ width: 280, height: 200, scrollTop: 0, total: 5 })
  expect(small.cols).toBe(7)
  expect(small.totalRows).toBe(1)
  expect(small.totalHeight).toBe(36)
  expect(small.startIndex).toBe(0)
  expect(small.endIndex).toBe(5)
  expect(small.offsetTop).toBe(0)
})

it('windows a large grid around scrollTop with clamped overscan and exact spacer height', () => {
  const top = virtualGridRange({ width: 280, height: 195, scrollTop: 0, total: 400 })
  expect(top.cols).toBe(7)
  expect(top.totalRows).toBe(Math.ceil(400 / 7))
  expect(top.totalHeight).toBe(58 * 36 + 57 * 3)
  expect(top.startIndex).toBe(0)
  expect(top.endIndex).toBe(8 * 7)
  expect(top.offsetTop).toBe(0)

  const mid = virtualGridRange({ width: 280, height: 195, scrollTop: 10 * 39, total: 400 })
  expect(mid.startIndex).toBe(7 * 7)
  expect(mid.endIndex).toBe(18 * 7)
  expect(mid.offsetTop).toBe(7 * 39)

  const bottom = virtualGridRange({ width: 280, height: 195, scrollTop: top.totalHeight, total: 400 })
  expect(bottom.endIndex).toBe(400)
  expect(bottom.startIndex).toBeLessThan(400)
  expect(bottom.offsetTop).toBeGreaterThan(0)
})

it('recalculates column counts cleanly when container width narrows or widens', () => {
  expect(virtualGridRange({ width: 20, height: 150, scrollTop: 0, total: 10 }).cols).toBe(1)
  expect(virtualGridRange({ width: 125, height: 150, scrollTop: 0, total: 10 }).cols).toBe(3)
  expect(virtualGridRange({ width: 400, height: 150, scrollTop: 0, total: 10 }).cols).toBe(10)
})
