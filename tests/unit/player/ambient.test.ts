import { expect, it } from 'vite-plus/test'
import { ambientDefaults, paintAmbient, sampleHeight, sampleWidth, type AmbientOptions } from '../../../src/player/ambient-sample'

type Color = [number, number, number]
const frame = (color: (x: number, y: number) => Color) => {
  const data = new Uint8ClampedArray(sampleWidth * sampleHeight * 4)
  for (let y = 0; y < sampleHeight; y++) {
    for (let x = 0; x < sampleWidth; x++) data.set([...color(x, y), 255], (y * sampleWidth + x) * 4)
  }
  return data
}
const viewport = { width: 1280, height: 720 }
const player = { left: 320, top: 180, width: 640, height: 360 }
const output = () => ({ width: 64, height: 36, data: new Uint8ClampedArray(64 * 36 * 4) })
const split = frame(x => x < sampleWidth / 2 ? [200, 70, 35] : [35, 70, 200])
const draw = (options: Partial<AmbientOptions>, pixels = split, movie = viewport) => {
  const target = output()
  paintAmbient(pixels, target, viewport, player, movie, { ...ambientDefaults, enabled: true, ...options }, 1)
  return (x: number, y: number) => {
    const offset = (y * target.width + x) * 4
    return Array.from(target.data.slice(offset, offset + 4))
  }
}

it('starts off and limits ambient light to the requested sides and spread', () => {
  expect(ambientDefaults).toEqual({ enabled: false, area: 'around', spread: 100, fill: 'edge' })
  const around = draw({})
  expect(around(15, 17)[3]).toBeGreaterThan(0)
  expect(around(32, 28)[3]).toBeGreaterThan(0)
  expect(around(0, 0)[3]).toBe(0)
  expect(draw({ area: 'sides' })(32, 28)[3]).toBe(0)
  expect(draw({ area: 'top-bottom' })(15, 17)[3]).toBe(0)
  expect(draw({ area: 'full-page' })(0, 0)[3]).toBeGreaterThan(0)
  expect(draw({ spread: 25 })(12, 17)[3]).toBe(0)
  expect(draw({ spread: 200 })(12, 17)[3]).toBeGreaterThan(0)
})

it('follows the nearest picture edge through a pillarbox and can stretch the full frame instead', () => {
  const stripes = frame(x => x < 6 ? [255, 0, 0] : x > 25 ? [0, 0, 255] : [0, 230, 0])
  const portrait = { width: 108, height: 192 }
  const edge = draw({ fill: 'edge' }, stripes, portrait)
  expect(edge(21, 17)[0]).toBeGreaterThan(210)
  expect(edge(42, 17)[2]).toBeGreaterThan(210)
  const full = draw({ fill: 'stretch' }, stripes, portrait)
  expect(full(21, 17)[1]).toBeGreaterThan(180)
})

it('averages the picture inside symmetric black bars and boosts saturation in vivid mode', () => {
  const bars = frame((x, y) => x < 4 || x >= 28 || y < 2 || y >= 16 ? [0, 0, 0] : [100, 100, 100])
  expect(draw({ fill: 'average' }, bars)(10, 15).slice(0, 3)).toEqual([0, 0, 0])
  expect(draw({ fill: 'average' }, bars)(15, 15).slice(0, 3)).toEqual([100, 100, 100])
  const average = draw({ fill: 'average' })
  expect(average(15, 15)).toEqual(average(48, 15))
  const plain = frame(() => [120, 80, 85])
  expect(draw({ fill: 'vivid' }, plain)(15, 15)[0]).toBeGreaterThan(draw({ fill: 'edge' }, plain)(15, 15)[0]!)
})

it('blends scene changes into the same small output without altering the source pixels', () => {
  const target = output()
  const light = frame(() => [200, 200, 200])
  const dark = frame(() => [0, 0, 0])
  const opts = { ...ambientDefaults, enabled: true }
  paintAmbient(light, target, viewport, player, viewport, opts, 1)
  paintAmbient(dark, target, viewport, player, viewport, opts, 0.5)
  const offset = (15 * target.width + 15) * 4
  expect(Array.from(target.data.slice(offset, offset + 3))).toEqual([100, 100, 100])
  expect(light[0]).toBe(200)
  expect(dark[0]).toBe(0)
})
