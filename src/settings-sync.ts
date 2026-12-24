import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { syncFile, type SyncState } from './account-file'
import { collection } from './collection'
import {
  onStoredChange, parsePreferences, preferenceValues, saveStored, storedDefaults, type StoredPreferences,
} from './preferences'

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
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

/** Signed out, the settings are this browser's own. The first account to connect takes them over if it has none. */
export const syncSettings = (initial: StoredPreferences, apply: (value: StoredPreferences) => void,
  show: (state: SyncState) => void, open?: Parameters<typeof syncFile>[2]) => {
  let device = initial
  let current = initial
  let base = initial
  let sent = initial
  let seed = true
  const display = (next: StoredPreferences) => {
    if (!same(current, next)) {
      current = next
      apply(next)
    }
  }
  const link = syncFile<StoredPreferences>({
    path: 'settings/v1/settings.json', field: 'settings', parse: parsePreferences, content: preferenceValues,
    dirty: () => !same(current, base),
    merge: remote => {
      sent = current
      return mergePreferences(base, sent, remote ?? (seed ? device : storedDefaults()))
    },
    saved: next => {
      seed = false
      base = next
      // A slider can move while the save is in flight. Keep its newest value for the next pass.
      display(sent === current ? next : mergePreferences(sent, current, next))
    },
    reset: wasConnected => {
      if (wasConnected) seed = false
      base = device
      display(device)
    },
  }, show, open)
  const receive = onStoredChange(next => {
    device = next
    if (!link.connected()) { base = next; display(next) }
  })
  return {
    save: (next: StoredPreferences) => {
      current = next
      if (!link.connected()) {
        device = next
        saveStored(next)
      }
      link.changed()
    },
    unsaved: () => link.connected() && !same(current, base),
    retry: link.retry,
    stop: () => { link.stop(); receive() },
  }
}

/** Route feed settings and player controls through the same account and device preferences. */
export const useSettingsSync = (stored: { current: StoredPreferences }, apply: (value: StoredPreferences) => void) => {
  const [state, setState] = useState<SyncState>('checking')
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
    /** The FKN account does not have the last change yet, and a reload would lose it. */
    unsaved: () => sync.current?.unsaved(),
    retry: () => sync.current?.retry(),
  }
}
