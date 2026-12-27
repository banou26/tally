import { coerceAmbientArea, coerceAmbientFillMode, coerceAmbientSpread } from '@banou/media-player/ambient'
import { ambientDefaults, type AmbientOptions } from './player/ambient-options'
import { dockPreference, type DockLayout } from './player/mini-layout'
import { isProvider, type Selection } from './player/magni-client'
import { defaults as chatDefaults, type Preferences as ChatPreferences } from './chat/preferences'
import { overlayDefaults, overlayOptions, type OverlayOptions } from './chat/overlay-options'
import { feedDefaults, interests, languageCodes, recordingViews, type FeedOptions, type RecordingPage } from './collection'
import { plainObject } from './kept'

/** Local key storing non-default viewer preferences in browser storage without identifiers or URLs. */
export const PREFS_KEY = 'tally.prefs'
export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const

/** Sidebar follow sort modes persisted across sessions. */
export type FollowOrder = 'recommended' | 'viewers' | 'name'

/** Global chat and watch choices excluding per-watch ephemeral theater state. */
export type StoredChatPreferences = Omit<ChatPreferences, 'theater' | 'trackedUsers'>

/** All directory previews share sound, separately from the main player. */
export type PreviewOptions = { enabled: boolean, autoplay: boolean, sound: boolean, volume: number }

/** Persisted viewer preferences with safe fallback defaults. */
export type StoredPreferences = {
  light: boolean
  keepPlaying: boolean
  shareActivity: boolean
  autoWatchTogether: boolean
  autoMusic?: Selection | false
  dock?: DockLayout
  closeMiniOnHome: boolean
  lowLatency: boolean
  showChat: boolean
  volume: number
  audible: number
  muted: boolean
  playbackRate: number
  quality?: number
  railOrder: FollowOrder
  feed: FeedOptions
  ambient: AmbientOptions
  previews: PreviewOptions
  overScreen: OverlayOptions
  chat: StoredChatPreferences
}

const orders = new Set<FollowOrder>(['recommended', 'viewers', 'name'])
const validRate = (value: unknown): value is number =>
  typeof value === 'number' && (PLAYBACK_RATES as readonly number[]).includes(value)

const initialChat = (): StoredChatPreferences => {
  const { theater: _ephemeral, trackedUsers: _names, ...rest } = chatDefaults
  return { ...rest }
}

/** Fresh default viewer preferences. */
export const storedDefaults = (): StoredPreferences => ({
  light: false,
  keepPlaying: true,
  shareActivity: false,
  autoWatchTogether: false,
  closeMiniOnHome: false,
  lowLatency: true,
  showChat: true,
  volume: 1,
  audible: 1,
  muted: false,
  playbackRate: 1,
  quality: undefined,
  railOrder: 'recommended',
  feed: feedDefaults(),
  ambient: { ...ambientDefaults },
  previews: { enabled: true, autoplay: true, sound: false, volume: 1 },
  overScreen: { ...overlayDefaults },
  chat: initialChat(),
})

const unit = (value: unknown, min: number): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > 1) return
  return Math.round(value * 100) / 100
}

const validateAmbient = (raw: unknown): AmbientOptions => plainObject(raw) ? {
  enabled: raw.enabled === true,
  area: coerceAmbientArea(raw.area),
  fill: coerceAmbientFillMode(raw.fill),
  spread: coerceAmbientSpread(raw.spread),
} : { ...ambientDefaults }

const validatePreviews = (value: unknown): PreviewOptions => ({
  enabled: !plainObject(value) || value.enabled !== false,
  autoplay: !plainObject(value) || value.autoplay !== false,
  sound: plainObject(value) && value.sound === true,
  volume: plainObject(value) ? unit(value.volume, .01) ?? 1 : 1,
})

const validateFeed = (value: unknown): FeedOptions => {
  const next = feedDefaults()
  if (!plainObject(value)) return next
  for (const key of ['resume', 'timeline', 'hideCounts', 'compact', 'reduce'] as const) {
    if (typeof value[key] === 'boolean') next[key] = value[key]
  }
  for (const key of Object.keys(recordingViews) as RecordingPage[]) {
    const choice = value[key]
    if (choice === 'calendar' || choice === 'timeline' || (choice === 'grid' && key !== 'followingTimelineView')) next[key] = choice
  }
  for (const key of ['channelColumns', 'channelRows'] as const) {
    const n = value[key]
    if (typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= (key === 'channelColumns' ? 6 : 100)) next[key] = n
  }
  const chosen = value.interests
  if (Array.isArray(chosen)) {
    const filters = interests.filter(name => chosen.includes(name))
    if (filters.length < interests.length && (filters.length || !chosen.length)) next.interests = filters
  }
  const { languages } = value
  if (Array.isArray(languages) && languageCodes.some(code => languages.includes(code))) {
    next.languages = languageCodes.filter(code => languages.includes(code))
  }
  return next
}

const validateChat = (raw: unknown): StoredChatPreferences => {
  const next = initialChat()
  if (!plainObject(raw)) return next
  for (const key of Object.keys(next) as (keyof StoredChatPreferences)[]) {
    const value = raw[key]
    if (key === 'highlight' || key === 'blocked') {
      if (typeof value === 'string') next[key] = value.slice(0, 1000)
    } else if (key === 'fontSize') {
      if (typeof value === 'number' && Number.isInteger(value) && value >= 12 && value <= 20) next[key] = value
    } else if (key === 'columnWidth') {
      if (typeof value === 'number' && Number.isInteger(value) && value >= 280 && value <= 720) next[key] = value
    } else if (typeof value === 'boolean') {
      next[key] = value
    }
  }
  return next
}

/** Undefined where the browser or the viewer blocks it. */
export const storage = (): Storage | undefined => {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return }
}

/** Read and validate preferences without writing defaults or cleaning corrupt values on mount. */
export const loadStored = (): StoredPreferences => {
  const store = storage()
  try {
    const raw = store?.getItem(PREFS_KEY)
    if (raw) return parsePreferences(JSON.parse(raw))
  } catch { /* A damaged or unavailable device copy must not block startup. */ }
  return storedDefaults()
}

/** Both the device and FKN copies use the same field allowlist and bounds. */
export const parsePreferences = (parsed: unknown): StoredPreferences => {
  const next = storedDefaults()
  if (!plainObject(parsed)) return next
  if (typeof parsed.light === 'boolean') next.light = parsed.light
  if (typeof parsed.keepPlaying === 'boolean') next.keepPlaying = parsed.keepPlaying
  next.shareActivity = parsed.shareActivity === true
  next.autoWatchTogether = parsed.autoWatchTogether === true
  if (parsed.autoMusic === false || parsed.autoMusic === 'all' || isProvider(parsed.autoMusic)) next.autoMusic = parsed.autoMusic
  if (typeof parsed.closeMiniOnHome === 'boolean') next.closeMiniOnHome = parsed.closeMiniOnHome
  next.dock = dockPreference(parsed.dock)
  if (typeof parsed.lowLatency === 'boolean') next.lowLatency = parsed.lowLatency
  if (typeof parsed.showChat === 'boolean') next.showChat = parsed.showChat
  if (typeof parsed.muted === 'boolean') next.muted = parsed.muted
  const volume = unit(parsed.volume, 0)
  if (volume !== undefined) next.volume = volume
  const audible = unit(parsed.audible, 0.01)
  if (audible !== undefined) next.audible = audible
  if (next.volume === 0) next.muted = true
  else if (next.audible === 1 && volume !== undefined && volume < 1 && parsed.audible === undefined) next.audible = volume
  if (validRate(parsed.playbackRate)) next.playbackRate = parsed.playbackRate
  if (typeof parsed.quality === 'number' && Number.isInteger(parsed.quality) && parsed.quality >= 144 && parsed.quality <= 4320) {
    next.quality = parsed.quality
  }
  if (typeof parsed.railOrder === 'string' && orders.has(parsed.railOrder as FollowOrder)) {
    next.railOrder = parsed.railOrder as FollowOrder
  }
  next.ambient = validateAmbient(parsed.ambient)
  next.feed = validateFeed(parsed.feed)
  next.previews = validatePreviews(parsed.previews)
  next.overScreen = overlayOptions(parsed.overScreen)
  next.chat = validateChat(parsed.chat)
  return next
}

const diffRecord = <T extends Record<string, unknown>>(value: T, base: T): Partial<T> | undefined => {
  const out: Partial<T> = {}
  let count = 0
  for (const key of Object.keys(base) as (keyof T)[]) {
    if (value[key] !== base[key]) {
      out[key] = value[key]
      count++
    }
  }
  return count ? out : undefined
}

/** Serialize only known, non-default settings. What the viewer watches or saves has a file of its own. */
export const preferenceValues = (value: StoredPreferences) => {
  const base = storedDefaults()
  const validatedChat = validateChat(value.chat)
  const validatedAmbient = validateAmbient(value.ambient)
  const diff: Record<string, unknown> = {}
  if (value.light !== base.light) diff.light = value.light
  if (value.keepPlaying !== base.keepPlaying) diff.keepPlaying = value.keepPlaying
  if (value.shareActivity === true) diff.shareActivity = true
  if (value.autoWatchTogether === true) diff.autoWatchTogether = true
  if (value.autoMusic === false || value.autoMusic === 'all' || isProvider(value.autoMusic)) diff.autoMusic = value.autoMusic
  if (value.closeMiniOnHome === true) diff.closeMiniOnHome = true
  const dock = dockPreference(value.dock)
  if (dock) diff.dock = dock
  if (value.lowLatency !== base.lowLatency) diff.lowLatency = value.lowLatency
  if (value.showChat !== base.showChat) diff.showChat = value.showChat
  const volume = unit(value.volume, 0) ?? base.volume
  const audible = unit(value.audible, 0.01) ?? base.audible
  const muted = volume === 0 ? true : value.muted
  if (volume !== base.volume) diff.volume = volume
  if (audible !== base.audible) diff.audible = audible
  if (muted !== base.muted) diff.muted = muted
  if (validRate(value.playbackRate) && value.playbackRate !== base.playbackRate) diff.playbackRate = value.playbackRate
  if (typeof value.quality === 'number' && Number.isInteger(value.quality) && value.quality >= 144 && value.quality <= 4320) {
    diff.quality = value.quality
  }
  if (orders.has(value.railOrder) && value.railOrder !== base.railOrder) diff.railOrder = value.railOrder
  const feedDiff = diffRecord(validateFeed(value.feed), base.feed)
  if (feedDiff) diff.feed = feedDiff
  const ambientDiff = diffRecord(validatedAmbient, base.ambient)
  if (ambientDiff) diff.ambient = ambientDiff
  const previewDiff = diffRecord(validatePreviews(value.previews), base.previews)
  if (previewDiff) diff.previews = previewDiff
  const overlayDiff = diffRecord(overlayOptions(value.overScreen), base.overScreen)
  if (overlayDiff) diff.overScreen = overlayDiff
  const chatDiff = diffRecord(validatedChat, base.chat)
  if (chatDiff) diff.chat = chatDiff
  return diff
}

/** Remove the device key when all settings have their initial values. */
export const saveStored = (value: StoredPreferences) => {
  const store = storage()
  if (!store) return
  const diff = preferenceValues(value)
  try {
    if (!Object.keys(diff).length) store.removeItem(PREFS_KEY)
    else store.setItem(PREFS_KEY, JSON.stringify(diff))
  } catch { /* Browser storage is optional, including inside the FKN shell. */ }
}

/** Notify when another same-origin tab updates or clears viewer preferences. */
export const onStoredChange = (listener: (next: StoredPreferences) => void) => {
  const changed = (event: StorageEvent) => {
    // Same-origin frames also emit events for their tab-only storage.
    const store = storage()
    if (!store) return
    try { if (event.storageArea !== store) return } catch { return }
    if (event.key !== null && event.key !== PREFS_KEY) return
    listener(loadStored())
  }
  window.addEventListener('storage', changed)
  return () => window.removeEventListener('storage', changed)
}
