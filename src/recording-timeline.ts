import type { LibraryEntry } from './collection'

const two = (value: number) => String(value).padStart(2, '0')
const dayOf = (date: Date) => date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate())
const printedDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', numberingSystem: 'latn' })
const fold = (value: string) => value.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase().trim()

type Criteria = { from: string, to: string, query: string, oldest: boolean }
export type RecordingDay<T> = { day: string, label: string, entries: T[] }

/** Group the viewer's loaded recordings only. Twitch's cards have no more than a day, so the recordings of one day
 * keep the order of their list. Undated rows stay last in either direction, and both range endpoints are included. */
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

/** Use local noon and local dates throughout. A day is not always 24 hours long. */
export const monthDays = (day: string) => {
  const start = new Date(day + 'T12:00:00')
  start.setDate(1)
  const length = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate()
  const dates = Array.from({ length }, (_, index) => {
    const date = new Date(start)
    date.setDate(index + 1)
    return { date, key: dayOf(date) }
  })
  return { start, offset: (start.getDay() + 6) % 7, dates }
}
