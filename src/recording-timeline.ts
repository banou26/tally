import type { LibraryEntry } from './collection'

const two = (value: number) => String(value).padStart(2, '0')
const dayOf = (date: Date) => date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate())
const printedDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const fold = (value: string) => value.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase().trim()

// Twitch's account cards often carry only the localized label shown on the
// page. Keep calendar days distinct from elapsed hours across DST changes.
const daysBack = (now: number, days: number) => {
  const date = new Date(now)
  return date.setDate(date.getDate() - days)
}
const relativeTime = (text: string, now: number) => {
  if (/^(?:now|just now|today|a l'instant|aujourd'hui|今日)$/.test(text)) return now
  if (/^(?:yesterday|hier|昨日)$/.test(text)) return daysBack(now, 1)
  if (/^(?:avant-hier|the day before yesterday|一昨日)$/.test(text)) return daysBack(now, 2)
  const match = /^(?:il y a\s+)?(\d{1,4}|an?|un|une)\s*([a-z]+|秒|分|時間|日|週間)(?:\s+ago|前)?$/.exec(text)
  if (!match) return
  const n = /^\d/.test(match[1]!) ? Number(match[1]) : 1
  const unit = match[2]!
  if (/^(?:s|secs?|seconds?|secondes?|秒)$/.test(unit)) return now - n * 1000
  if (/^(?:m|mins?|minutes?|分)$/.test(unit)) return now - n * 60_000
  if (/^(?:h|hrs?|hours?|heures?|時間)$/.test(unit)) return now - n * 3600_000
  if (/^(?:d|j|days?|jours?|日)$/.test(unit)) return daysBack(now, n)
  if (/^(?:w|weeks?|semaines?|週間)$/.test(unit)) return daysBack(now, n * 7)
}

/** Read an exact publication time where supplied. Never treat a card's
 * position in a list, its views or playback progress as a publication date. */
export const recordingTime = (value: string | undefined, now: number) => {
  if (!value) return
  const text = fold(value)
  if (/^\d{4}-\d\d-\d\d(?:t.*)?$/.test(text)) {
    const day = text.slice(0, 10)
    if (dayOf(new Date(day + 'T12:00:00')) !== day) return
    const time = Date.parse(text.length === 10 ? day + 'T00:00:00' : value)
    if (Number.isFinite(time)) return { time, estimated: false }
    return
  }
  if (/^[a-z]{3,9} \d{1,2}, \d{4}$/.test(text)) {
    const time = Date.parse(value)
    if (Number.isFinite(time)) return { time, estimated: false }
  }
  const time = relativeTime(text, now)
  if (time != null) return { time, estimated: true }
}

type Criteria = { from: string, to: string, query: string, oldest: boolean }
type Day<T> = { day: string, label: string, estimated: boolean, entries: T[] }

/** Group the viewer's loaded recordings only. Preserve source order for ties,
 * keep undated rows last in either direction and include both range endpoints. */
export const recordingDays = <T extends LibraryEntry>(
  entries: readonly T[], now: number, { from, to, query, oldest }: Criteria,
) => {
  const today = dayOf(new Date(now))
  const yesterday = dayOf(new Date(daysBack(now, 1)))
  const terms = fold(query).split(/\s+/).filter(Boolean)
  const rows = entries.flatMap(entry => {
    if (terms.length) {
      const text = fold([entry.title, entry.name, entry.channel, entry.game].join(' '))
      if (!terms.every(term => text.includes(term))) return []
    }
    const stamp = recordingTime(entry.date, now)
    const day = stamp ? dayOf(new Date(stamp.time)) : ''
    if ((from && day < from) || (to && (!day || day > to))) return []
    return [{ entry, day, stamp }]
  })
  rows.sort((a, b) => a.stamp && b.stamp ? (oldest ? 1 : -1) * (a.stamp.time - b.stamp.time)
    : a.stamp ? -1 : b.stamp ? 1 : 0)
  const groups: Day<T>[] = []
  for (const { entry, day, stamp } of rows) {
    let group = groups.at(-1)
    if (group?.day !== day) {
      const label = !stamp ? 'Date unavailable' : day === today ? 'Today'
        : day === yesterday ? 'Yesterday' : printedDay.format(stamp.time)
      group = { day, label, estimated: false, entries: [] }
      groups.push(group)
    }
    group.estimated ||= !!stamp?.estimated
    group.entries.push(entry)
  }
  return groups
}
