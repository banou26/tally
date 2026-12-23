import type { Category } from './catalog'
import type { LibraryEntry, Reminder } from './collection'
import { recordingTime } from './recording-timeline'
import { fromRoute } from './routes'

type Item = { at: number, value?: unknown }

/** What the viewer saved in Tally, by shelf and name, such as `pin/lake` or `later/video/123`. An item without a value was
 * removed. Each has the time of its last change in ms, and the newest change wins in every tab and on every device. */
export type Kept = Record<string, Item>

export const plainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

const limits: Record<string, number> = { 'history/video': 100, history: 50, moment: 200 }
const day = 24 * 60 * 60_000

const tidy = (items: Kept): Kept => {
  const cleared = items['cleared/history']?.at ?? 0
  const counts: Record<string, number> = {}
  return Object.fromEntries(Object.entries(items).sort(([a, one], [b, other]) => other.at - one.at || (a < b ? -1 : 1)).filter(([key, item]) => {
    if (key.startsWith('history/') && item.at <= cleared) return false
    // The name of a reminder ends with the start of its broadcast.
    if (key.startsWith('reminder/') && Number(key.split('/')[2]) < Date.now() - day) return false
    const shelf = key.startsWith('history/video/') ? 'history/video' : key.slice(0, key.indexOf('/'))
    // A removed item stays too, or another device brings it back. It takes no place away from the others.
    const row = 'value' in item ? shelf : shelf + ' removed'
    counts[row] = (counts[row] ?? 0) + 1
    return counts[row] <= (limits[row] ?? 2000)
  }).sort(([a], [b]) => a < b ? -1 : 1))
}

/** Everything but what was removed. */
export const present = (items: Kept): Kept => Object.fromEntries(Object.entries(items).filter(([, item]) => 'value' in item))

/** The order of the two does not matter, so every device ends with the same items. */
export const joinKept = (mine: Kept, theirs: Kept) => {
  const next = { ...mine }
  for (const [key, item] of Object.entries(theirs)) {
    const own = next[key]
    if (!own || item.at > own.at || (item.at === own.at && JSON.stringify(item) > JSON.stringify(own))) next[key] = item
  }
  return tidy(next)
}

/** Items of a newer Tally stay as they are, so that this one cannot take them out of the shared file. Showing one checks it. */
export const readKept = (raw: unknown): Kept => Object.fromEntries(plainObject(raw) ? Object.entries(raw).filter((entry): entry is [string, Item] =>
  /^[a-z]+\/./.test(entry[0]) && plainObject(entry[1]) && Number.isSafeInteger(entry[1].at)) : [])

const text = (value: unknown) => typeof value === 'string' ? value.slice(0, 300) : undefined
const picture = (value: unknown) => typeof value === 'string' && value.startsWith('https://') ? value : undefined
const amount = (value: unknown, most: number) => typeof value === 'number' && value >= 0 && value <= most ? value : undefined

/** A label such as "2 days ago" is only true today. */
const dayOf = (date?: string) => {
  const found = recordingTime(date, Date.now())
  return found?.estimated ? new Date(new Date(found.time).setHours(12, 0, 0, 0)).toISOString() : found && date
}

/** What a card shows on another day. Chapters and view counts are read anew, and the place is the history's. */
export const packEntry = ({ title, thumbnail, name, channel, avatar, verified, verifiedAt, duration, game, date }: LibraryEntry) => ({
  title, thumbnail, name, channel, avatar, verified, verifiedAt, duration, game, date: dayOf(date),
})

export const readEntry = (name: string, value: unknown): LibraryEntry | undefined => {
  const target = fromRoute('#/' + name)
  if (!target || !plainObject(value)) return
  if (target.kind === 'video') target.seconds = Math.floor(amount(value.seconds, 99_999_999) ?? 0)
  const joined = Array.isArray(value.verifiedAt) ? value.verifiedAt.filter(Number.isSafeInteger) : undefined
  return {
    target, title: text(value.title) ?? '', thumbnail: picture(value.thumbnail) ?? '', name: text(value.name), channel: text(value.channel),
    avatar: picture(value.avatar), verified: value.verified === true || undefined, verifiedAt: joined,
    duration: text(value.duration), progress: amount(value.progress, 100), game: text(value.game), date: text(value.date),
  }
}

/** The number of viewers is only true today. */
export const packCategory = ({ name, cover, tags }: Category) => ({ name, cover, tags })

export const readCategory = (slug: string, value: unknown): Category | undefined => plainObject(value) ? {
  slug, name: text(value.name) || slug, cover: picture(value.cover) ?? '', viewers: '',
  tags: Array.isArray(value.tags) ? value.tags.flatMap(tag => text(tag) || []).slice(0, 10) : [],
} : undefined

export const packReminder = ({ name, title }: Reminder) => ({ name, title })

export const readReminder = (key: string, value: unknown): Reminder | undefined => {
  const [login, starts] = key.split('/')
  if (login && Number(starts) && plainObject(value)) {
    return { key, login, name: text(value.name) || login, title: text(value.title) ?? '', starts: Number(starts) }
  }
}

/** A moment is named after its recording and the time it was saved. */
export const readMoment = (id: string, value: unknown) => {
  if (!plainObject(value)) return
  const entry = readEntry(id.slice(0, id.lastIndexOf('/')), value.entry)
  const label = text(value.label)
  const time = amount(value.time, 99_999_999)
  const end = amount(value.end, 99_999_999)
  if (entry && label && time !== undefined) return { id, entry, label, time, end: end !== undefined && end > time ? end : undefined }
}
