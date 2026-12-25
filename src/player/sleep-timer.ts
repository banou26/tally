export const SLEEP_PRESETS = [0, 15, 30, 45, 60] as const

export type SleepPreset = (typeof SLEEP_PRESETS)[number]

/** What the viewer chose and when that ends. With 0 minutes it has run out, and nothing has played since. */
export type Sleep = { minutes: number, end?: number }

/** Human-readable menu label for a sleep timer duration in minutes. */
export const sleepLabel = (minutes: number) => minutes > 0 ? minutes + ' min' : 'Off'

/** Format remaining countdown milliseconds as m:ss or h:mm:ss, rounding partial seconds up. */
export const formatSleepRemaining = (ms: number) => {
  const total = Math.ceil(Math.max(0, ms) / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hours ? hours + ':' + pad(minutes) + ':' + pad(seconds) : minutes + ':' + pad(seconds)
}
