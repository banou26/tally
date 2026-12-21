import { useSyncExternalStore } from 'preact/compat'
import type { Category, Chapter } from './catalog'
import type { Target } from './routes'

/** Presentation data for a public destination. No player URL or account credential belongs here. */
export type LibraryEntry = {
  target: Target
  title: string
  thumbnail: string
  name?: string
  channel?: string
  avatar?: string
  verified?: boolean
  verifiedAt?: number[]
  duration?: string
  chapters?: Chapter[]
  progress?: number
  game?: string
  views?: string
  date?: string
}

/** Times are in media seconds. Only a matching broadcast clock can restore a live marker after a channel switch. */
export type SavedMoment = {
  id: number
  entry: LibraryEntry
  label: string
  time: number
  end?: number
  broadcast?: number
  source?: symbol
  image?: string
}

/** A schedule item supplied by the channel, keyed independently of any viewer account. */
export type Reminder = { key: string, login: string, name: string, title: string, starts: number }

/** Presentation choices for browsing. Null means all categories. */
export type FeedOptions = {
  resume: boolean
  timeline: boolean
  hideCounts: boolean
  compact: boolean
  reduce: boolean
  channelColumns: number
  channelRows: number
  interests: string[] | null
}

/** The only valid Following shortcuts. */
export const interests = ['Games', 'Creative', 'Outdoors', 'Music'] as const

/** The Library keeps its personal contents separate from these portable choices. */
export const feedDefaults = (): FeedOptions => ({
  resume: true, timeline: false, hideCounts: false, compact: false, reduce: false, interests: null,
  channelColumns: 0, channelRows: 0,
})

type Shelf = {
  pins: string[]
  hidden: string[]
  categories: Category[]
  saved: LibraryEntry[]
  history: LibraryEntry[]
  resume: LibraryEntry[]
  dismissed: string[]
  moments: SavedMoment[]
  reminders: Reminder[]
  settings: FeedOptions
}

/** A seek changes the destination time, not the identity of a recording in the library. */
export const entryKey = (target: Target) => target.kind + '/' + target.id

const initial = (): Shelf => ({
  pins: [], hidden: [], categories: [], saved: [], history: [], resume: [], dismissed: [], moments: [], reminders: [],
  settings: feedDefaults(),
})

const toggle = (values: string[], value: string) =>
  values.includes(value) ? values.filter(id => id !== value) : [...values, value]

/** A bounded, tab-only library. Destroy the personal state on sign-out or account replacement. */
export const createCollection = () => {
  let state = initial()
  let sequence = 0
  const listeners = new Set<() => void>()
  const update = (patch: Partial<Shelf>) => {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }
  return {
    read: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    reset() { update({ ...initial(), settings: state.settings }) },
    configure(patch: Partial<FeedOptions>) { update({ settings: { ...state.settings, ...patch } }) },
    togglePin(login: string) {
      update({ pins: toggle(state.pins, login), hidden: state.hidden.filter(id => id !== login) })
    },
    movePin(login: string, delta: number) {
      const pins = [...state.pins]
      const i = pins.indexOf(login)
      if (i < 0 || i + delta < 0 || i + delta >= pins.length) return
      pins.splice(i, 1)
      pins.splice(i + delta, 0, login)
      update({ pins })
    },
    toggleHidden(login: string) {
      update({ hidden: toggle(state.hidden, login), pins: state.pins.filter(id => id !== login) })
    },
    toggleCategory(category: Category) {
      const others = state.categories.filter(row => row.slug !== category.slug)
      update({ categories: others.length === state.categories.length ? [category, ...others] : others })
    },
    toggleSaved(entry: LibraryEntry) {
      const others = state.saved.filter(row => entryKey(row.target) !== entryKey(entry.target))
      update({ saved: others.length === state.saved.length ? [entry, ...others] : others })
    },
    setResume(resume: LibraryEntry[]) {
      if (resume !== state.resume) update({ resume })
    },
    dismiss(target: Target) {
      const id = entryKey(target)
      if (!state.dismissed.includes(id)) update({ dismissed: [...state.dismissed, id] })
    },
    remember(entry: LibraryEntry, resumed = false) {
      const key = entryKey(entry.target)
      const history = [entry, ...state.history.filter(row => entryKey(row.target) !== key)].slice(0, 100)
      const dismissed = resumed ? state.dismissed.filter(id => id !== key) : state.dismissed
      update({ history, dismissed })
    },
    clearHistory() { update({ history: [] }) },
    removeHistory(key: string) { update({ history: state.history.filter(row => entryKey(row.target) !== key) }) },
    saveMoment(mark: Omit<SavedMoment, 'id'>) {
      const label = mark.label.trim().slice(0, 120)
      if (!label || !Number.isFinite(mark.time) || mark.time < 0 ||
        (mark.end != null && (!Number.isFinite(mark.end) || mark.end <= mark.time))) return
      const next = { ...mark, label, id: ++sequence }
      update({ moments: [next, ...state.moments].slice(0, 200) })
      return next
    },
    removeMoment(id: number) { update({ moments: state.moments.filter(mark => mark.id !== id) }) },
    toggleReminder(reminder: Reminder) {
      const others = state.reminders.filter(item => item.key !== reminder.key)
      update({ reminders: others.length === state.reminders.length ? [reminder, ...others] : others })
    },
  }
}

/** Shared by the channel rail, discovery views, watch page and Library in this tab. */
export const collection = createCollection()

/** Subscribe to the tab's latest saved items and presentation choices. */
export const useCollection = () => useSyncExternalStore(collection.subscribe, collection.read)

/** Prefer positions reached here to older provider rows, including completed recordings. */
export const continueWatching = ({ history, resume, dismissed }: Shelf) => {
  const seen = new Set(dismissed)
  return [...history, ...resume].filter(entry => {
    const key = entryKey(entry.target)
    if (seen.has(key) || entry.target.kind !== 'video') return false
    seen.add(key)
    return entry.target.seconds > 0 && (entry.progress ?? 0) < 100
  })
}
