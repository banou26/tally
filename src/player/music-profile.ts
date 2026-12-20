import FFT from 'fft.js'
import { MAX_SECONDS, MIN_SECONDS, RATE } from './magni-client'

const size = 2048
const step = size / 2
const taper = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size))
const fft = new FFT(size)

/**
 * Estimate whether a 16 kHz mono window contains sustained, tuned music.
 * The first 12 buckets describe notes across octaves, the rest their register.
 * This coarse description is only for comparing adjacent windows in memory.
 */
export const musicProfile = (samples: Float32Array) => {
  if (samples.length < MIN_SECONDS * RATE || samples.length > MAX_SECONDS * RATE) return
  let power = 0
  for (const n of samples) power += n * n
  if (!Number.isFinite(power) || power < 1e-8 * samples.length) return
  const floor = Math.max(0.0001, power / samples.length * size * 0.004)
  const frame = new Float64Array(size)
  const bins = new Float64Array(size * 2)
  const level = new Float64Array(step)
  const notes = new Float32Array(60)
  let previous = new Uint8Array(step)
  let next = new Uint8Array(step)
  let frames = 0, active = 0, sustained = 0, chords = 0
  let x = 0, y = 0, weight = 0
  for (let start = 0; start + size <= samples.length; start += step) {
    frames++
    let energy = 0
    for (let i = 0; i < size; i++) {
      const value = samples[start + i]! * taper[i]!
      frame[i] = value
      energy += value * value
    }
    if (energy <= floor) {
      previous.fill(0)
      continue
    }
    active++
    fft.realTransform(bins, frame)
    let strongest = 0
    // Compare local peaks from 86 Hz to 3.9 kHz. Track them across three
    // overlapping windows so that a short sound effect contributes little.
    for (let i = 8; i <= 503; i++) {
      const magnitude = Math.hypot(bins[2 * i]!, bins[2 * i + 1]!)
      level[i] = magnitude
      if (i >= 11 && i <= 500) strongest = Math.max(strongest, magnitude)
    }
    next.fill(0)
    let stable = 0
    for (let i = 11; i <= 500; i++) {
      const peak = level[i]!
      const left = level[i - 1]!, right = level[i + 1]!
      if (peak < strongest * 0.11 || peak < left || peak <= right ||
        peak < 1.7 * Math.max(level[i - 3]!, level[i + 3]!)) continue
      const run = 1 + Math.max(previous[i - 1]!, previous[i]!, previous[i + 1]!)
      next[i] = run
      if (run >= 3) stable++

      // Interpolate the Hann-window peak. Tuned notes cluster around a common
      // fraction of a semitone, including music tuned slightly away from A440.
      const bin = i + 2 * (right - left) / (peak + left + right)
      const note = 69 + 12 * Math.log2(bin * RATE / size / 440)
      const mass = Math.sqrt(peak / strongest)
      const pitch = Math.round(note) % 12
      const band = 12 + Math.max(0, Math.min(47, Math.floor((note - 36) / 1.5)))
      notes[pitch] = notes[pitch]! + mass
      notes[band] = notes[band]! + mass
      x += mass * Math.cos(2 * Math.PI * note)
      y += mass * Math.sin(2 * Math.PI * note)
      weight += mass
    }
    if (stable) sustained++
    if (stable > 1) chords++
    const old = previous
    previous = next
    next = old
  }
  if (!weight || active < frames * 0.7 || sustained < frames * 0.4 || chords < frames * 0.17 ||
    Math.hypot(x, y) < weight * 0.2) return
  for (let i = 0; i < notes.length; i++) {
    const share = notes[i]! / weight
    if (share > (i < 12 ? 0.6 : 0.32)) return
    notes[i] = share * (i < 12 ? 0.4 : 0.6)
  }
  return notes
}

const distance = (a: Float32Array, b: Float32Array) => {
  let difference = 0
  for (let i = 0; i < a.length; i++) difference += Math.abs(a[i]! - b[i]!)
  return difference / 2
}

/** Require a sustained change or two quiet windows. The cooldown survives silence, seeking and pauses. */
export const musicChanges = () => {
  let playing: Float32Array | undefined
  let previous: Float32Array | undefined
  let candidate: Float32Array | undefined
  let quiet = 0
  let nextLookup = 0
  let variation = 0.4
  const reset = () => {
    playing = undefined
    previous = undefined
    candidate = undefined
    quiet = 0
  }
  const decide = (profile: Float32Array | undefined, now: number): 'search' | 'keep' | 'clear' => {
    if (!profile) {
      candidate = undefined
      if (++quiet < 2) return 'keep'
      reset()
      return 'clear'
    }
    quiet = 0
    if (playing && previous) {
      // Compare the new window with the smoothed song, but estimate ordinary
      // variation between consecutive windows so alternating phrases count.
      const difference = distance(playing, profile)
      if (difference < Math.max(0.28, Math.min(0.4, variation * 1.5))) {
        candidate = undefined
        variation = Math.max(variation * 0.92, distance(previous, profile))
        previous = profile
        for (let i = 0; i < playing.length; i++) playing[i] = playing[i]! * 0.75 + profile[i]! * 0.25
        return 'keep'
      }
      if (!candidate || distance(candidate, profile) > Math.min(0.35, difference * 0.9)) {
        candidate = profile
        return 'keep'
      }
      reset()
    }
    if (now < nextLookup) return 'clear'
    nextLookup = now + 90_000
    playing = profile.slice()
    previous = profile
    variation = 0.4
    return 'search'
  }
  return { decide, reset }
}
