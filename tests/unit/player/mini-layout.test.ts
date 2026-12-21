import { expect, it } from 'vite-plus/test'
import { defaultDock, dockBounds, dockPreference, dockRect, dragDock, edges } from '../../../src/player/mini-layout'

const desktop = dockBounds({ width: 1280, height: 800, header: 58 })

it('projects moves relative to the usable viewport and retains the preferred size on a smaller display', () => {
  const large = { width: 720, x: 1, y: 1 }
  const short = dockBounds({ width: 780, height: 390, header: 72 })
  const before = dockRect(large, short)
  expect(before).toEqual({ width: 373, height: 286, top: 88, left: 391 })
  const moved = dragDock(large, short, 'move', -900, -900)
  expect(moved).toEqual({ ...large, x: 0 })
  expect(dockRect(moved, desktop)).toEqual({ width: 720, height: 481, top: 303, left: 16 })
  expect(dockRect(defaultDock, desktop)).toEqual({ width: 400, height: 301, left: 864, top: 483 })
})

it('all edges and corners keep the opposite anchor, including at both limits', () => {
  const layout = { width: 400, x: .45, y: .4 }
  const first = dockRect(layout, desktop)
  for (const edge of edges) {
    for (const step of [0, 40, 8000, -8000]) {
      const dx = edge.includes('left') ? -step : step
      const dy = (edge.includes('top') ? -step : step) * 9 / 16
      const box = dockRect(dragDock(layout, desktop, edge, dx, dy), desktop)
      if (step === 0) expect(box).toEqual(first)
      if (step === 40) expect(box.width).toBe(440)
      if (step < 0) expect(box.width).toBe(280)
      expect(box.left).toBeGreaterThanOrEqual(desktop.left)
      expect(box.top).toBeGreaterThanOrEqual(desktop.top)
      expect(box.left + box.width).toBeLessThanOrEqual(desktop.right)
      expect(box.top + box.height).toBeLessThanOrEqual(desktop.bottom)
      if (edge.includes('left')) expect(box.left + box.width).toBe(first.left + first.width)
      if (edge.includes('right')) expect(box.left).toBe(first.left)
      if (edge.includes('top')) expect(box.top + box.height).toBe(first.top + first.height)
      if (edge.includes('bottom')) expect(box.top).toBe(first.top)
      expect(box.height).toBe(Math.round(box.width * 9 / 16) + 76)
    }
  }
})

it('rejects partial or non-finite layouts and keeps only bounded numbers', () => {
  for (const value of [null, [], {}, { width: 380 }, { ...defaultDock, width: '400' },
    { ...defaultDock, y: NaN }, { ...defaultDock, x: Infinity }, defaultDock]) {
    expect(dockPreference(value)).toBeUndefined()
  }
  expect(dockPreference({ width: 12800, x: -1, y: 5, channel: 'older' })).toEqual({ width: 1200, x: 0, y: 1 })
  expect(dockPreference({ width: 400.7, x: .2, y: .9 })).toEqual({ width: 401, x: .2, y: .9 })
})
