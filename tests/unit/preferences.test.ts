import { afterEach, expect, it, vi } from 'vite-plus/test'
import { PREFS_KEY, loadStored, onStoredChange, saveStored, storedDefaults } from '../../src/preferences'
import { playerAudio } from '../../src/player/audio'
import { preferredLevelIndex } from '../../src/player/engine'

const memoryStorage = () => {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, String(v)) },
    removeItem: (k: string) => { map.delete(k) },
    clear: () => { map.clear() },
  }
}

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

afterEach(() => {
  vi.unstubAllGlobals()
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
  else delete (globalThis as { localStorage?: Storage }).localStorage
})

it('reads clean defaults without eager writes and rejects invalid or corrupt values', () => {
  const store = memoryStorage()
  const spy = vi.spyOn(store, 'setItem')
  vi.stubGlobal('localStorage', store)

  expect(loadStored()).toEqual(storedDefaults())
  expect(spy).not.toHaveBeenCalled()

  store.setItem(PREFS_KEY, 'not-json{')
  expect(loadStored()).toEqual(storedDefaults())
  expect(store.getItem(PREFS_KEY)).toBe('not-json{')

  store.setItem(PREFS_KEY, JSON.stringify({
    light: 'yes',
    volume: 5,
    playbackRate: 3,
    quality: 1080.5,
    railOrder: 'bogus',
    ambient: { enabled: 1, area: 'mars', fill: 'neon', spread: 999 },
    previews: { autoplay: 0, sound: 'true', enabled: 'no', channel: 'studio', volume: NaN },
    chat: {
      timestamps: true, theater: true, highlight: 'a'.repeat(2000), trackedUsers: 'b'.repeat(2000),
      hideBots: true, left: 'nope', scrollVolume: false, columnWidth: 2000,
    },
  }))
  const loaded = loadStored()
  expect(loaded.light).toBe(false)
  expect(loaded.volume).toBe(1)
  expect(loaded.playbackRate).toBe(1)
  expect(loaded.quality).toBeUndefined()
  expect(loaded.railOrder).toBe('recommended')
  expect(loaded.ambient).toEqual({ enabled: false, area: 'around', fill: 'edge', spread: 200 })
  expect(loaded.previews).toEqual({ enabled: true, autoplay: true, sound: false, volume: 1 })
  expect(loaded.chat.timestamps).toBe(true)
  expect(loaded.chat.hideBots).toBe(true)
  expect(loaded.chat.left).toBe(false)
  expect(loaded.chat.columnWidth).toBe(0)
  expect(loaded.chat.highlight).toHaveLength(1000)
  expect(loaded.chat).not.toHaveProperty('trackedUsers')
  expect(loaded.chat).not.toHaveProperty('scrollVolume')
})

it('stores only non-default values and deletes the key when restored to defaults', () => {
  const store = memoryStorage()
  vi.stubGlobal('localStorage', store)

  const dirty = {
    ...storedDefaults(),
    light: true,
    volume: 0.35,
    audible: 0.35,
    playbackRate: 1.5,
    quality: 720,
    railOrder: 'viewers' as const,
    ambient: { enabled: true, area: 'full-page' as const, fill: 'vivid' as const, spread: 140 },
    chat: { ...storedDefaults().chat, timestamps: false, sync: false, mentions: false, reverse: true, roleStyle: true, trackedUsers: 'alice' },
  }
  saveStored(dirty)
  expect(JSON.parse(store.getItem(PREFS_KEY)!)).toEqual({
    light: true,
    volume: 0.35,
    audible: 0.35,
    playbackRate: 1.5,
    quality: 720,
    railOrder: 'viewers',
    ambient: { enabled: true, area: 'full-page', fill: 'vivid', spread: 140 },
    chat: { timestamps: false, sync: false, mentions: false, reverse: true, roleStyle: true },
  })

  saveStored(storedDefaults())
  expect(store.getItem(PREFS_KEY)).toBeNull()
})

it('tolerates blocked storage and throwing localStorage getters without throwing', () => {
  vi.stubGlobal('localStorage', {
    getItem() { throw new Error('Blocked') },
    setItem() { throw new Error('Blocked') },
    removeItem() { throw new Error('Blocked') },
  })
  expect(loadStored()).toEqual(storedDefaults())
  expect(() => saveStored({ ...storedDefaults(), light: true })).not.toThrow()

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new Error('Blocked getter') },
  })
  expect(loadStored()).toEqual(storedDefaults())
  expect(() => saveStored({ ...storedDefaults(), light: true })).not.toThrow()
})

it('keeps only the mini player geometry and explicit logo choice alongside existing settings', () => {
  const store = memoryStorage()
  vi.stubGlobal('localStorage', store)
  store.setItem(PREFS_KEY, JSON.stringify({
    dock: { width: 550, x: .8, y: .2, target: 'sample' }, closeMiniOnHome: true, playbackRate: 1.25,
  }))
  const loaded = loadStored()
  expect(loaded.dock).toEqual({ width: 550, x: .8, y: .2 })
  saveStored(loaded)
  expect(JSON.parse(store.getItem(PREFS_KEY)!)).toEqual({
    dock: { width: 550, x: .8, y: .2 }, closeMiniOnHome: true, playbackRate: 1.25,
  })
  saveStored({ ...loaded, dock: { width: 400, x: 1, y: 1 }, closeMiniOnHome: false })
  expect(JSON.parse(store.getItem(PREFS_KEY)!)).toEqual({ playbackRate: 1.25 })
})

it('syncs cross-tab storage updates only for tally preferences in localStorage', () => {
  const store = memoryStorage()
  vi.stubGlobal('localStorage', store)
  const listeners = new Map<string, (e: unknown) => void>()
  vi.stubGlobal('window', {
    addEventListener: (name: string, fn: (e: unknown) => void) => listeners.set(name, fn),
    removeEventListener: (name: string) => listeners.delete(name),
  })

  const seen: Array<{ light: boolean, playbackRate: number }> = []
  const stop = onStoredChange(next => seen.push({ light: next.light, playbackRate: next.playbackRate }))
  store.setItem(PREFS_KEY, JSON.stringify({ light: true, playbackRate: 1.5 }))
  listeners.get('storage')?.({ storageArea: memoryStorage(), key: PREFS_KEY })
  listeners.get('storage')?.({ storageArea: store, key: 'other.key' })
  expect(seen).toEqual([])
  listeners.get('storage')?.({ storageArea: store, key: PREFS_KEY })
  expect(seen).toEqual([{ light: true, playbackRate: 1.5 }])
  stop()
  expect(listeners.size).toBe(0)
})

it('reports explicit viewer audio changes without firing on initial apply', () => {
  const changes: Array<{ volume: number, audible: number, muted: boolean }> = []
  const audio = playerAudio({ volume: 0.4, audible: 0.4, muted: false }, next => changes.push(next))
  const video = { volume: 1, muted: false, dispatchEvent: () => true } as unknown as HTMLVideoElement
  audio.apply(video)
  expect(video.volume).toBe(0.4)
  expect(changes).toEqual([])
  audio.toggle(video)
  audio.step(video, 1)
  expect(changes).toEqual([
    { volume: 0.4, audible: 0.4, muted: true },
    { volume: 0.05, audible: 0.05, muted: false },
  ])
})

it('picks exact height at highest bitrate or highest resolution at or below preferred quality', () => {
  const levels = [
    { height: 480, bitrate: 1_200_000 },
    { height: 720, bitrate: 3_000_000 },
    { height: 720, bitrate: 4_500_000 },
    { height: 1080, bitrate: 6_500_000 },
  ]
  expect(preferredLevelIndex(levels, 720)).toBe(2)
  expect(preferredLevelIndex(levels, 900)).toBe(2)
  expect(preferredLevelIndex(levels, 360)).toBe(-1)
  expect(preferredLevelIndex([{ height: 720 }], 720)).toBe(-1)
})
