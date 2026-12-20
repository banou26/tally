import { expect, it } from 'vite-plus/test'
import { RATE } from '../../../src/player/magni-client'
import { musicChanges, musicProfile } from '../../../src/player/music-profile'

const wave = (tone: (t: number) => number) => Float32Array.from({ length: 8 * RATE }, (_, i) => tone(i / RATE))
const note = (midi: number, t: number) => Math.sin(2 * Math.PI * t * 440 * 2 ** ((midi - 69) / 12))
const music = (transpose = 0, volume = 0.2) => wave(t => {
  const key = [48, 53, 55, 50][Math.floor(t * 2) % 4]! + transpose
  return volume * (note(key, t) + note(key + 4, t) + note(key + 7, t) + note(key + 12, t))
})

it('rejects silence, a steady tone, short alerts, speech-like sweeps, noise and invalid samples', () => {
  let seed = 185
  const noise = () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5
  const speech = wave(t => {
    const pitch = 63 + 4 * Math.sin(t * 7)
    return (note(pitch, t) + 0.4 * note(pitch + 12, t) + 0.2 * noise()) * Math.max(0, Math.cos(t * 19))
  })
  for (const clip of [
    wave(() => 0), wave(t => note(69, t)), wave(() => noise()),
    wave(t => t % 1 < 0.13 ? note(57 + Math.floor(t), t) : 0), speech,
    music().subarray(0, RATE), wave(() => NaN), new Float32Array(13 * RATE),
  ]) expect(musicProfile(clip)).toBeUndefined()
})

it('keeps a single match through volume changes, brief silence and a passing musical phrase', () => {
  const { decide: next } = musicChanges()
  const first = musicProfile(music())
  const second = musicProfile(music(15))
  expect(first).toHaveLength(60)
  expect(second).toHaveLength(60)
  expect(next(first, 0)).toBe('search')
  expect(next(musicProfile(music(0, 0.01)), 100_000)).toBe('keep')
  expect(next(undefined, 120_000)).toBe('keep')
  expect(next(second, 140_000)).toBe('keep')
  expect(next(first, 160_000)).toBe('keep')
  expect(next(second, 180_000)).toBe('keep')
  expect(next(second, 192_000)).toBe('search')
  expect(next(second, 900_000)).toBe('keep')
})

it('clears old titles without sending another sample inside the 90 second cooldown', () => {
  const { decide: next, reset } = musicChanges()
  const first = musicProfile(music())
  const second = musicProfile(music(15))
  expect(next(first, 0)).toBe('search')
  expect(next(second, 12_000)).toBe('keep')
  expect(next(second, 24_000)).toBe('clear')
  expect(next(second, 89_999)).toBe('clear')
  expect(next(second, 90_000)).toBe('search')
  expect(next(undefined, 102_000)).toBe('keep')
  expect(next(undefined, 114_000)).toBe('clear')
  expect(next(first, 126_000)).toBe('clear')
  expect(next(first, 180_000)).toBe('search')
  reset()
  expect(next(first, 200_000)).toBe('clear')
  expect(next(first, 270_000)).toBe('search')
})

it('distinguishes a subtle sustained change from ordinary variation within one song', () => {
  const { decide } = musicChanges()
  const chord = (mix: number) => Float32Array.of(1 - mix, mix)
  expect(decide(chord(0), 0)).toBe('search')
  for (let i = 1; i <= 12; i++) expect(decide(chord(0.02), i * 12_000)).toBe('keep')
  expect(decide(chord(0.35), 156_000)).toBe('keep')
  expect(decide(chord(0.02), 168_000)).toBe('keep')
  expect(decide(chord(0.35), 180_000)).toBe('keep')
  expect(decide(chord(0.36), 192_000)).toBe('search')

  const varying = musicChanges()
  varying.decide(chord(0), 0)
  for (let i = 1; i <= 12; i++) expect(varying.decide(chord(i % 2 * 0.36), i * 12_000)).toBe('keep')
  expect(varying.decide(chord(0.5), 156_000)).toBe('keep')
  expect(varying.decide(chord(0.5), 168_000)).toBe('keep')
})
