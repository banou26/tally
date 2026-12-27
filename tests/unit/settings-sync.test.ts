import { expect, test } from 'vitest'
import { mergePreferences } from '../../src/settings-sync'
import { parsePreferences, preferenceValues, storedDefaults } from '../../src/preferences'
import { recordingLayout, recordingViews, type RecordingPage } from '../../src/collection'

test('each recording page remembers its layout without retaining a channel, month or search term', () => {
  const keys = Object.keys(recordingViews) as RecordingPage[]
  const old = parsePreferences({ feed: { timeline: true } })
  for (const page of keys) {
    expect(recordingLayout(old.feed, page)).toBe('timeline')
    expect(recordingLayout(storedDefaults().feed, page)).toBe('grid')
    const value = parsePreferences({ feed: { [page]: 'calendar', channel: 'lake', search: 'Art', day: '2026-06-01' } })
    expect(preferenceValues(value)).toEqual({ feed: { [page]: 'calendar' } })
    expect(recordingLayout(parsePreferences(preferenceValues(value)).feed, page)).toBe('calendar')
    expect(preferenceValues(parsePreferences({ feed: { [page]: 'invalid' } }))).toEqual({})
  }
  const local = parsePreferences({ feed: { timeline: true, followingVideosView: 'grid', followingTimelineView: 'timeline' } })
  const remote = parsePreferences({ feed: { timeline: true, searchVideosView: 'calendar', followingTimelineView: 'calendar' } })
  const { feed } = mergePreferences(old, local, remote)
  expect(feed).not.toHaveProperty('followingTimelineView')
  expect(preferenceValues({ ...old, feed })).toEqual({ feed: { timeline: true, followingVideosView: 'grid', searchVideosView: 'calendar' } })
  expect(recordingLayout(feed, 'followingVideosView')).toBe('grid')
  expect(recordingLayout(feed, 'searchVideosView')).toBe('calendar')
  expect(recordingLayout(feed, 'continueView')).toBe('timeline')
})

test('only global preferences survive account storage, including quick filters and all player groups', () => {
  const dirty = {
    light: true, volume: .3, audible: .3, playbackRate: 1.5, quality: 720, shareActivity: true, autoWatchTogether: true,
    railOrder: 'viewers', dock: { width: 320, x: .25, y: .5 },
    ambient: { area: 'full-page', enabled: true }, previews: { volume: .5, sound: true },
    feed: { compact: true, timeline: true, resume: false, interests: ['Games', 'Music'], channelColumns: 2, channelRows: 3, languages: ['EN', 'JA'] },
    overScreen: { enabled: true, emojiAnimation: 'bounce' },
    chat: { timestamps: false, columnWidth: 352, blocked: 'avoid', fontSize: 16 },
  }
  const value = parsePreferences({
    ...dirty, unknown: 'ignore', pins: ['private'], session: 'private', history: ['private'], reconnect: 'cloud',
    chat: { ...dirty.chat, trackedUsers: 'private', theater: true, unknown: 'private' },
    feed: { ...dirty.feed, interests: ['Games', 'private', 'Music', 'Games'], languages: ['JA', 'private', 'EN', 'JA'], pins: ['private'] },
  })
  expect(preferenceValues(value)).toEqual(dirty)
  expect(parsePreferences(preferenceValues(value))).toEqual(value)
  expect(preferenceValues(parsePreferences({ feed: { compact: 'true', interests: ['not-a-filter'] } }))).toEqual({})
  expect(preferenceValues(parsePreferences({ feed: { interests: [] } }))).toEqual({ feed: { interests: [] } })
  for (const languages of [[], ['private'], 'EN', { EN: true }]) expect(preferenceValues(parsePreferences({ feed: { languages } }))).toEqual({})
  expect(preferenceValues(parsePreferences({ feed: { channelColumns: 30, channelRows: -1 } }))).toEqual({})
  expect(preferenceValues(parsePreferences({ shareActivity: 'true', autoWatchTogether: 'true', invite: 'private' }))).toEqual({})
})

test('the first mini player move survives a concurrent account read on a fresh device', () => {
  const base = storedDefaults()
  const dock = { width: 328, x: .75, y: .25 }
  const local = { ...base, dock }
  const remote = parsePreferences({ light: true, autoWatchTogether: true })
  expect(preferenceValues(mergePreferences(base, local, remote))).toEqual({ dock, light: true, autoWatchTogether: true })
  expect(preferenceValues(mergePreferences(local, base, { ...remote, dock }))).toEqual({ light: true, autoWatchTogether: true })
})

test('only sync a music service or explicit off, never recognition results or installation state', () => {
  const base = storedDefaults()
  for (const autoMusic of ['all', 'shazam', 'google', 'audd', false]) {
    const local = parsePreferences({ autoMusic, magniInstalled: true, song: 'private', samples: [1] })
    const next = mergePreferences(base, local, parsePreferences({ light: true }))
    expect(preferenceValues(next)).toEqual({ light: true, autoMusic })
  }
  for (const autoMusic of ['other', {}, true, null, '']) expect(preferenceValues(parsePreferences({ autoMusic }))).toEqual({})
})

test('free bonuses default on and a saved opt-out stays off without recording viewer or offer IDs', () => {
  expect(storedDefaults().chat.autoClaim).toBe(true)
  const off = parsePreferences({ chat: { autoClaim: false, viewer: 'private', claimID: 'private' } })
  expect(preferenceValues(off)).toEqual({ chat: { autoClaim: false } })
  expect(mergePreferences(storedDefaults(), off, parsePreferences({ light: true })).chat.autoClaim).toBe(false)
})

test('a three-way merge resets individual overrides, keeps independent edits and treats the speaker as a unit', () => {
  const base = parsePreferences({
    quality: 720, volume: .4, dock: { width: 320, x: 0, y: 1 }, previews: { sound: true, volume: .4 },
    chat: { stripes: true }, feed: { reduce: true },
  })
  const local = parsePreferences({ volume: .5, previews: { volume: .4 }, chat: { left: true }, feed: { reduce: true } })
  const remote = parsePreferences({
    quality: 720, volume: .4, muted: true, dock: base.dock, previews: { sound: true, volume: .7 },
    chat: { stripes: true, hideBots: true }, feed: { reduce: true, compact: true },
  })
  expect(mergePreferences(base, local, remote)).toEqual(parsePreferences({
    volume: .5, muted: false, previews: { volume: .7 }, chat: { left: true, hideBots: true },
    feed: { reduce: true, compact: true },
  }))
  expect(mergePreferences(base, base, storedDefaults())).toEqual(storedDefaults())
})
