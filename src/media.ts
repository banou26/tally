import type { Recording } from './twitch'

/** Parse the two duration formats shown on Twitch cards, never view counts or dates. */
export const durationSeconds = (value: string) => {
  const match = /^(?:(\d{1,4}):)?([0-5]?\d):([0-5]\d)$/.exec(value.trim())
  return match ? Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0
}

/** Seek from the end of a recording chosen by the viewer, without guessing which stream it belongs to. */
export const recordingPosition = (recording: Recording, back: number): Recording['target'] | undefined => {
  if (recording.target.kind !== 'video' || !Number.isSafeInteger(back) || back <= 0) return
  const seconds = durationSeconds(recording.duration)
  return seconds > back ? { ...recording.target, seconds: seconds - back } : undefined
}
