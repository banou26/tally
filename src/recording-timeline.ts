import type { LibraryEntry } from './collection'

const two = (value: number) => String(value).padStart(2, '0')
const dayOf = (date: Date) => date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate())
const printedDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', calendar: 'gregory', numberingSystem: 'latn' })
const fold = (value: string) => value.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase().trim()

type Criteria = { from: string, to: string, query: string, oldest: boolean }
export type RecordingDay<T> = { day: string, label: string, entries: T[] }

/** Group the viewer's loaded recordings by local day. For equal timestamps, Twitch lists newest first.
 * Oldest first reverses those ties too. Undated rows stay last and both range endpoints are included. */
export const recordingDays = <T extends LibraryEntry>(
  entries: readonly T[], now: number, { from, to, query, oldest }: Criteria,
) => {
  const today = dayOf(new Date(now))
  const before = new Date(now)
  before.setDate(before.getDate() - 1)
  const yesterday = dayOf(before)
  const terms = fold(query).split(/\s+/).filter(Boolean)
  const rows = entries.flatMap(entry => {
    if (terms.length) {
      const text = fold([entry.title, entry.name, entry.channel, entry.game].join(' '))
      if (!terms.every(term => text.includes(term))) return []
    }
    const time = Date.parse(entry.date ?? '')
    const day = Number.isFinite(time) ? dayOf(new Date(time)) : ''
    if ((from && day < from) || (to && (!day || day > to))) return []
    return [{ entry, day, time }]
  })
  const dated = rows.filter(row => row.day).sort((a, b) => b.time - a.time)
  if (oldest) dated.reverse()
  const groups: RecordingDay<T>[] = []
  for (const { entry, day, time } of [...dated, ...rows.filter(row => !row.day)]) {
    let group = groups.at(-1)
    if (group?.day !== day) {
      const label = !day ? 'Date unavailable' : day === today ? 'Today'
        : day === yesterday ? 'Yesterday' : printedDay.format(time)
      group = { day, label, entries: [] }
      groups.push(group)
    }
    group.entries.push(entry)
  }
  return groups
}

/** The keys already represent local days. Lay out those dates in UTC so even a time zone
 * that skipped a whole date cannot map two buttons to the same recordings. */
export const monthDays = (day: string) => {
  const start = new Date(day.slice(0, 7) + '-01T00:00:00Z')
  const end = new Date(start)
  end.setUTCMonth(end.getUTCMonth() + 1, 0)
  const length = end.getUTCDate()
  const dates = Array.from({ length }, (_, index) => {
    const date = new Date(start)
    date.setUTCDate(index + 1)
    return { date, key: date.toISOString().slice(0, 10) }
  })
  return { start, offset: (start.getUTCDay() + 6) % 7, dates }
}
