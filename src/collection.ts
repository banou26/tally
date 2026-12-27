import { useSyncExternalStore } from 'preact/compat'
import type { Category, Chapter } from './catalog'
import {
  joinKept, packCategory, packEntry, packReminder, readCategory, readEntry, readMoment, readReminder, type Kept,
} from './kept'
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
  id: string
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

/** These are page kinds, never channel names, account IDs or search terms. */
export const recordingViews = {
  followingVideosView: null, followingTimelineView: null, creatorVideosView: null,
  recentBroadcastsView: null, searchVideosView: null, continueView: null, watchLaterView: null,
}
export type RecordingPage = keyof typeof recordingViews
export type RecordingLayout = 'grid' | 'timeline' | 'calendar'

/** Presentation choices for browsing. Null means all categories. */
export type FeedOptions = Record<RecordingPage, RecordingLayout | null> & {
  resume: boolean
  timeline: boolean
  hideCounts: boolean
  compact: boolean
  reduce: boolean
  channelColumns: number
  channelRows: number
  interests: string[] | null
  /** Home, Live Channels and the categories show only these. Empty means all. */
  languages: string[]
}

/** The only valid Following shortcuts. */
export const interests = ['Games', 'Creative', 'Outdoors', 'Music'] as const

/** Every broadcast language that Twitch knows. */
export const languageCodes = 'ASL AR BG ZH_HK CA ZH CS DA NL EN FI FR DE EL HI HU ID IT JA KO MS NO PL PT RO RU SK ES SV TL TH TR UK VI OTHER'.split(' ')
const anyLanguage: string[] = []

/** These choices belong to the settings. What the viewer saves in the Library is a file of its own. */
export const feedDefaults = (): FeedOptions => ({
  ...recordingViews,
  resume: true, timeline: false, hideCounts: false, compact: false, reduce: false, interests: null,
  channelColumns: 0, channelRows: 0, languages: anyLanguage,
})

/** Older settings carry one shared Timeline flag. Each page inherits it until chosen separately. */
export const recordingLayout = (feed: FeedOptions, page: RecordingPage): RecordingLayout =>
  feed[page] ?? (page === 'followingTimelineView' || feed.timeline ? 'timeline' : 'grid')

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
  /** Items that this tab changed itself, such as the history of what it played. */
  played: Set<string>
  /** Off: what plays from now on stays in this tab. */
  keepHistory: boolean
  settings: FeedOptions
}

/** A seek changes the destination time, not the identity of a recording in the library. */
export const entryKey = (target: Target) => target.kind + '/' + target.id

const initial = (): Shelf => ({
  pins: [], hidden: [], categories: [], saved: [], history: [], resume: [], dismissed: [], moments: [], reminders: [],
  played: new Set(), keepHistory: true, settings: feedDefaults(),
})

/** The viewer's library. It belongs to this browser or to their FKN account, never to the Twitch account they use. */
export const createCollection = () => {
  let state = initial()
  let kept: Kept = {}
  // Only for this tab: moments on a live stream, and what plays while the history is off.
  let here: Kept = {}
  // This tab's own version of an item also has what is not kept, such as chapters or the picture of a moment.
  const own = new Map<string, { at: number, value: unknown }>()
  const listeners = new Set<() => void>()
  const update = (patch: Partial<Shelf>) => {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }
  const list = <T,>(shelf: string, read: (name: string, value: unknown) => T | undefined) =>
    Object.entries(joinKept(kept, here)).filter(([key, item]) => key.startsWith(shelf + '/') && 'value' in item)
      .sort(([, a], [, b]) => b.at - a.at).flatMap(([key, { at, value }]) => {
        const mine = own.get(key)
        return (mine?.at === at ? mine.value as T : read(key.slice(shelf.length + 1), value)) ?? []
      })
  const place = (login?: string) => login === undefined ? undefined : kept['pin/' + login]?.value as number
  const views: Record<string, () => Partial<Shelf>> = {
    pin: () => ({ pins: list('pin', (login, value) => typeof value === 'number' ? login : undefined).sort((a, b) => place(a)! - place(b)!) }),
    hide: () => ({ hidden: list('hide', login => login) }),
    category: () => ({ categories: list('category', readCategory) }),
    later: () => ({ saved: list('later', readEntry) }),
    history: () => ({ history: list('history', readEntry), played: new Set(own.keys()) }),
    cleared: () => ({ history: list('history', readEntry) }),
    dismissed: () => ({ dismissed: list('dismissed', id => id) }),
    moment: () => ({ moments: list<SavedMoment>('moment', readMoment) }),
    reminder: () => ({ reminders: list('reminder', readReminder) }),
    option: () => ({ keepHistory: kept['option/history']?.value !== false }),
  }
  const adopt = (nextKept: Kept, nextHere = here) => {
    const changed = new Set<string>()
    for (const [old, next] of [[kept, nextKept], [here, nextHere]] as const) {
      for (const key of Object.keys({ ...old, ...next })) if (old[key] !== next[key]) changed.add(key.slice(0, key.indexOf('/')))
    }
    if (!changed.size) return
    kept = nextKept
    here = nextHere
    for (const key of own.keys()) if (!kept[key] && !here[key]) own.delete(key)
    update(Object.assign({}, ...[...changed].map(shelf => views[shelf]?.())))
  }
  // Later than every change known here, also when the clock of another device runs ahead.
  const stamp = () => Math.max(Date.now(), ...[kept, here].flatMap(items => Object.values(items).map(item => item.at + 1)))
  const put = (key: string, value: unknown, mine?: unknown, tabOnly = false) => {
    const item = { [key]: { at: stamp(), value } }
    if (mine) own.set(key, { at: item[key]!.at, value: mine })
    if (tabOnly) adopt(kept, joinKept(here, item))
    else adopt(joinKept(kept, item))
  }
  const remove = (key: string) => {
    const { [key]: _, ...rest } = here
    adopt(kept[key] && 'value' in kept[key] ? joinKept(kept, { [key]: { at: stamp() } }) : kept, rest)
  }
  const toggle = (key: string, on: boolean, value: unknown, mine?: unknown) => on ? remove(key) : put(key, value, mine)
  return {
    read: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** What to store. The same object until something in it changes. */
    kept: () => kept,
    /** Take in what another tab, another device or an earlier visit saved. */
    join(items: Kept) { adopt(joinKept(kept, items)) },
    /** Keep nothing but these. What is only in this tab stays. */
    only(items: Kept) { adopt(joinKept({}, items)) },
    /** Another person's library, or nobody's. */
    replace(items: Kept) {
      own.clear()
      adopt(joinKept({}, items), {})
    },
    configure(patch: Partial<FeedOptions>) { update({ settings: { ...state.settings, ...patch } }) },
    togglePin(login: string) {
      remove('hide/' + login)
      toggle('pin/' + login, state.pins.includes(login), (place(state.pins.at(-1)) ?? 0) + 1)
    },
    movePin(login: string, delta: number) {
      const i = state.pins.indexOf(login) + delta
      const others = state.pins.filter(id => id !== login)
      if (others.length === state.pins.length || i < 0 || i > others.length) return
      const before = place(others[i - 1])
      const after = place(others[i])
      put('pin/' + login, before === undefined ? after! - 1 : after === undefined ? before + 1 : (before + after) / 2)
    },
    /** After an unfollow a channel is neither pinned nor hidden. */
    forget(login: string) {
      remove('pin/' + login)
      remove('hide/' + login)
    },
    toggleHidden(login: string) {
      remove('pin/' + login)
      toggle('hide/' + login, state.hidden.includes(login), true)
    },
    toggleCategory(category: Category) {
      toggle('category/' + category.slug, state.categories.some(row => row.slug === category.slug), packCategory(category), category)
    },
    toggleSaved(entry: LibraryEntry) {
      const { target } = entry
      const id = entryKey(target)
      toggle('later/' + id, state.saved.some(row => entryKey(row.target) === id), packEntry(entry),
        { ...entry, target: target.kind === 'video' ? { ...target, seconds: 0 } : target, progress: undefined })
    },
    /** Rows from the viewer's Twitch account. They leave with it. */
    setResume(resume: LibraryEntry[]) {
      if (resume !== state.resume) update({ resume })
    },
    dismiss(target: Target) { put('dismissed/' + entryKey(target), true) },
    remember(entry: LibraryEntry, resumed = false) {
      const id = entryKey(entry.target)
      if (resumed && state.keepHistory) remove('dismissed/' + id)
      const { target, progress } = entry
      put('history/' + id, { ...packEntry(entry), progress, seconds: target.kind === 'video' ? target.seconds : undefined }, entry, !state.keepHistory)
      // A reminder has done its work once its stream plays. That can be later than planned.
      for (const { key, login, starts } of state.reminders) if (id === 'live/' + login && starts <= Date.now()) remove('reminder/' + key)
    },
    clearHistory() { adopt(joinKept(kept, { 'cleared/history': { at: stamp() } })) },
    removeHistory(key: string) { remove('history/' + key) },
    toggleKeepHistory() { put('option/history', !state.keepHistory) },
    saveMoment(mark: Omit<SavedMoment, 'id'>) {
      const label = mark.label.trim().slice(0, 120)
      const { entry, time, end } = mark
      if (!label || !Number.isFinite(time) || time < 0 || (end != null && (!Number.isFinite(end) || end <= time))) return
      const next = { ...mark, label, id: entryKey(entry.target) + '/' + stamp() }
      put('moment/' + next.id, { entry: packEntry(entry), label, time, end }, next, entry.target.kind === 'live')
      return next
    },
    removeMoment(id: string) { remove('moment/' + id) },
    toggleReminder(reminder: Reminder) {
      toggle('reminder/' + reminder.key, state.reminders.some(item => item.key === reminder.key), packReminder(reminder), reminder)
    },
  }
}

/** Shared by the channel rail, discovery views, watch page and Library. */
export const collection = createCollection()

/** Subscribe to the latest saved items and presentation choices. */
export const useCollection = () => useSyncExternalStore(collection.subscribe, collection.read)

/** Where the viewer left a recording: here, or on Twitch if they got further there and this tab has not played it. */
const placeOf = ({ history, resume, played }: Shelf, id: string) => {
  const row = ({ target }: LibraryEntry) => target.kind === 'video' && target.id === id
  const here = history.find(row)
  const there = resume.find(row)
  return here && there && !played.has('history/video/' + id) && (there.progress ?? 0) > (here.progress ?? 0) ? there : here ?? there
}

/** The same recording, to go on where the viewer left it. */
export const atLastPlace = <T extends LibraryEntry>(entry: T, state: Shelf): T => {
  const place = entry.target.kind === 'video' && placeOf(state, entry.target.id)
  return place ? { ...entry, target: place.target, progress: place.progress, duration: entry.duration || place.duration } : entry
}

/** Unfinished recordings, the latest play first. */
export const continueWatching = (state: Shelf) => {
  const ids = [...state.history, ...state.resume].flatMap(({ target }) =>
    target.kind === 'video' && !state.dismissed.includes(entryKey(target)) ? target.id : [])
  return [...new Set(ids)].map(id => placeOf(state, id)!)
    .filter(({ target, progress }) => target.kind === 'video' && target.seconds > 0 && (progress ?? 0) < 100)
}
