import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { collection } from './collection'
import {
  onStoredChange, parsePreferences, preferenceValues, saveStored, storedDefaults, type StoredPreferences,
} from './preferences'

const path = 'settings/v1/settings.json'
type Client = typeof import('./platform').default.settings
type Status = 'checking' | 'device' | 'locked' | 'synced' | 'saving' | 'offline'

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
const bounded = async <T>(request: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('FKN settings timeout')), 15_000)
    })])
  } finally { clearTimeout(timer) }
}
const changedFields = <T extends Record<string, unknown>>(base: T, local: T, remote: T) => {
  const next = { ...remote }
  // Optional settings such as the first dock position can be absent from the baseline.
  for (const key of Object.keys({ ...base, ...local }) as (keyof T)[]) {
    if (!same(base[key], local[key])) next[key] = local[key]
  }
  return next
}

/** Replay only this device's edits over a fresh account copy, including edits back to defaults. */
export const mergePreferences = (base: StoredPreferences, local: StoredPreferences, remote: StoredPreferences) => {
  const next = changedFields(base, local, remote)
  next.chat = changedFields(base.chat, local.chat, remote.chat)
  next.feed = changedFields(base.feed, local.feed, remote.feed)
  next.previews = changedFields(base.previews, local.previews, remote.previews)
  next.overScreen = changedFields(base.overScreen, local.overScreen, remote.overScreen)
  next.ambient = changedFields(base.ambient, local.ambient, remote.ambient)
  // The last audible level and mute flag are part of the same speaker adjustment.
  if (base.volume !== local.volume || base.audible !== local.audible || base.muted !== local.muted) {
    next.volume = local.volume
    next.audible = local.audible
    next.muted = local.muted
  }
  return parsePreferences(next)
}

const readSettings = async (fs: Client['fs']) => {
  try {
    const { data, updatedAt } = await bounded(fs.readFileSealed(path))
    if (!updatedAt || data.length > 64 * 1024) throw Error('Invalid settings file')
    const file = JSON.parse(new TextDecoder().decode(data))
    if (file?.version !== 1 || !file.settings || typeof file.settings !== 'object' || Array.isArray(file.settings)) {
      throw Error('Unsupported settings file')
    }
    return { updatedAt, value: parsePreferences(file.settings) }
  } catch (error) {
    if (!fs.isNotFound(error)) throw error
  }
}

/** Account values stay in memory. A different account must never inherit a pending write or a cached profile. */
export const syncSettings = (initial: StoredPreferences, apply: (value: StoredPreferences) => void,
  show: (state: Status) => void, open = async () => (await import('./platform')).default.settings) => {
  let device = initial
  let current = initial
  let base = initial
  let connected = false
  let seed = true
  let client: Client | undefined
  let state: Status = 'checking'
  let generation = 0
  let running = false
  let again = false
  let stopped = false
  let stopAccount: (() => void) | undefined
  let pending: ReturnType<typeof setTimeout>
  let tabs: BroadcastChannel | undefined
  const status = (next: Status) => {
    state = next
    show(next)
  }
  const display = (next: StoredPreferences) => {
    if (!same(current, next)) {
      current = next
      apply(next)
    }
  }
  const reset = () => {
    generation++
    clearTimeout(pending)
    running = again = false
    if (connected) seed = false
    connected = false
    base = device
    status('checking')
    display(device)
  }
  const reconcile = async (fs: Client['fs'], token: number) => {
    const available = await fs.availability()
    if (token !== generation) return
    if (available === 'unknown') return status('offline')
    if (available === 'disconnected') {
      if (connected) reset()
      return status('device')
    }
    connected = true
    const access = await bounded(fs.encryption())
    if (token !== generation) return
    if (!access.unlocked) return status('locked')
    for (let attempt = 0; attempt < 3; attempt++) {
      const remote = await readSettings(fs)
      if (token !== generation) return
      const snapshot = current
      const next = mergePreferences(base, snapshot, remote?.value ?? (seed ? device : storedDefaults()))
      const settings = preferenceValues(next)
      if (!same(settings, remote ? preferenceValues(remote.value) : {})) {
        try {
          // FKN pins the account synchronously on every call. No await between the generation check and this write.
          await bounded(fs.promises.writeFile(path, JSON.stringify({ version: 1, settings }), { ifUpdatedAt: remote?.updatedAt ?? null }))
        } catch (error) {
          if (token !== generation) return
          if (fs.isConflict(error) && attempt < 2) continue
          throw error
        }
        if (token !== generation) return
        tabs?.postMessage(null)
      }
      seed = false
      base = next
      // A slider can move while the save is in flight. Keep its newest value for the next pass.
      display(snapshot === current ? next : mergePreferences(snapshot, current, next))
      return status(same(current, base) ? 'synced' : 'saving')
    }
  }
  const refresh = async () => {
    if (stopped || !client) return
    if (running) { again = true; return }
    const token = generation
    running = true
    try {
      await reconcile(client.fs, token)
    } catch (error) {
      if (token !== generation) return
      if (client.fs.isAccountChanged(error)) reset()
      status('offline')
    } finally {
      if (token === generation) {
        running = false
        if (again) { again = false; void refresh() }
      }
    }
  }
  const start = async () => {
    try {
      const api = await open()
      if (stopped) return
      const unsubscribe = await api.account.onChange(change => {
        if (stopped) return
        if (change.switched) reset()
        void refresh()
      })
      if (stopped) return unsubscribe()
      stopAccount = unsubscribe
      client = api
      await refresh()
    } catch { if (!stopped) status('offline') }
  }
  const save = (next: StoredPreferences) => {
    current = next
    if (!connected) {
      device = next
      saveStored(next)
    }
    if (state === 'device' || state === 'locked') return
    if (connected && state !== 'checking') status('saving')
    clearTimeout(pending)
    pending = setTimeout(refresh, 350)
  }
  const receive = onStoredChange(next => {
    device = next
    if (!connected) { base = next; display(next) }
  })
  const events = new AbortController()
  const { signal } = events
  const visible = () => { if (!document.hidden) void refresh() }
  const flush = () => {
    if (connected && !same(current, base)) {
      clearTimeout(pending)
      void refresh()
    }
  }
  try {
    tabs = new BroadcastChannel('tally.settings')
    tabs.onmessage = visible
  } catch { /* A blocked channel can still refresh when the tab becomes visible. */ }
  document.addEventListener('visibilitychange', () => document.hidden ? flush() : visible(), { signal })
  window.addEventListener('pagehide', flush, { signal })
  window.addEventListener('focus', visible, { signal })
  window.addEventListener('online', visible, { signal })
  const interval = setInterval(() => { if (state !== 'device') visible() }, 60_000)
  void start()
  return {
    save,
    retry: async () => {
      if (!client) return start()
      const token = generation
      try {
        if (state === 'device') await client.account.login()
        else if (state === 'locked') await client.fs.unlock()
        if (token === generation) await refresh()
      } catch { if (token === generation) status('offline') }
    },
    stop: () => {
      stopped = true
      generation++
      clearTimeout(pending)
      clearInterval(interval)
      events.abort()
      tabs?.close()
      stopAccount?.()
      receive()
    },
  }
}

/** Route feed settings and player controls through the same account and device preferences. */
export const useSettingsSync = (stored: { current: StoredPreferences }, apply: (value: StoredPreferences) => void) => {
  const [state, setState] = useState<Status>('checking')
  const sync = useRef<ReturnType<typeof syncSettings> | undefined>(undefined)
  const latest = useRef(apply)
  latest.current = apply
  useLayoutEffect(() => {
    const link = syncSettings(stored.current, next => {
      latest.current(next)
      collection.configure(next.feed)
    }, setState)
    sync.current = link
    collection.configure(stored.current.feed)
    let previous = collection.read().settings
    const unsubscribe = collection.subscribe(() => {
      const feed = collection.read().settings
      if (feed === previous) return
      previous = feed
      if (same(feed, stored.current.feed)) return
      stored.current = { ...stored.current, feed }
      link.save(stored.current)
    })
    return () => { unsubscribe(); link.stop(); sync.current = undefined }
  }, [])
  return {
    state,
    save: (value: StoredPreferences) => sync.current?.save(value),
    retry: () => void sync.current?.retry(),
  }
}
