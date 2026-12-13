import { expect, it } from 'vite-plus/test'
import {
  AMBIENT_BARS_FILTER_DEFAULT, AMBIENT_BARS_FILTER_VIVID, AMBIENT_SPREAD_MAX, AMBIENT_SPREAD_MIN,
  computeAverageFrameColor, computeContainedVideoRect, detectSymmetricBarCrop,
} from '@banou/media-player/ambient'
import { ambientDefaults, ambientLayout } from '../../../src/player/ambient-options'

it('preserves the existing off-by-default options and spread scale', () => {
  expect(ambientDefaults).toEqual({ enabled: false, area: 'around', fill: 'edge', spread: 100 })
  expect([AMBIENT_SPREAD_MIN, AMBIENT_SPREAD_MAX]).toEqual([25, 200])
  const layout = (spread: number) => ambientLayout({ ...ambientDefaults, spread }).glow
  expect(layout(25).left).toBe('-1.60rem')
  expect(layout(100).left).toBe('-6.40rem')
  expect(layout(200).left).toBe('-12.80rem')
})

it('places the glow at the selected edges and uses only the glow in full-page mode', () => {
  const select = (area: typeof ambientDefaults.area) => ambientLayout({ ...ambientDefaults, area })
  expect(select('around').glow).toMatchObject({ position: 'absolute', top: '-4.80rem', left: '-6.40rem' })
  expect(select('sides').glow).toMatchObject({ top: '0px', bottom: '0px' })
  expect(select('top-bottom').glow).toMatchObject({ left: '0px', right: '0px' })
  expect(select('full-page')).toMatchObject({ bars: undefined, glow: { position: 'fixed', mask: 'none' } })
})

it('uses the shared filters for normal and vivid bars', () => {
  for (const fill of ['edge', 'stretch', 'average', 'vivid'] as const) {
    const { glow, bars } = ambientLayout({ ...ambientDefaults, fill })
    expect(bars).toBe(fill === 'vivid' ? AMBIENT_BARS_FILTER_VIVID : AMBIENT_BARS_FILTER_DEFAULT)
    expect(glow.filterSpec.blurUnits).toBeGreaterThan(0)
    expect(glow.filterSpec.saturate).toBeGreaterThan(1)
  }
})

it('matches a narrow movie and averages only the picture inside encoded matte bars', () => {
  const rect = computeContainedVideoRect(640, 360, 108, 192)
  expect(rect.x).toBeCloseTo(218.75)
  expect(rect.width).toBeCloseTo(202.5)
  const frame = new Uint8ClampedArray(32 * 18 * 4)
  for (let y = 2; y < 16; y++) {
    for (let x = 4; x < 28; x++) frame.set([90, 136, 224, 255], (y * 32 + x) * 4)
  }
  const crop = detectSymmetricBarCrop(frame, 32, 18)
  expect(crop).toEqual({ x: 4, y: 2, w: 24, h: 14 })
  expect(computeAverageFrameColor(frame, 32, 18, crop)).toMatch(/90\D+136\D+224/)
})
