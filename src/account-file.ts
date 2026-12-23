import { plainObject } from './kept'

type Client = typeof import('./platform').default.settings
export type SyncState = 'checking' | 'device' | 'locked' | 'synced' | 'saving' | 'offline'

/** One private file in the viewer's FKN account. Its owner keeps and merges the value. */
type AccountFile<T> = {
  path: string
  /** The field with the value, beside the file's version. */
  field: string
  parse: (value: unknown) => T
  /** The part to store, empty if there is nothing to keep. Nothing is written while it equals the file. */
  content: (value: T) => object
  /** Whose account is connected, before anything is read. Called again after a switch. */
  claim?: (account: string) => void
  /** What the account should hold, given what it holds now. */
  merge: (remote?: T) => T
  /** The account now holds this value. */
  saved: (value: T) => void
  /** Whether this browser has changes that the account lacks. */
  dirty: () => boolean
  /** The connection ended or changed. Whose account comes next is not known yet, and it can be the same one. */
  reset: (wasConnected: boolean) => void
  /** Nobody is signed in to FKN. */
  nobody?: () => void
}

const bounded = async <T>(request: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('FKN storage timeout')), 15_000)
    })])
  } finally { clearTimeout(timer) }
}

/** Keep a file in step with the viewer's other tabs and devices. A different account must never inherit a pending write. */
export const syncFile = <T>(file: AccountFile<T>, show: (state: SyncState) => void,
  open = async () => (await import('./platform')).default.settings) => {
  let connected = false
  let claimed = false
  let client: Client | undefined
  let state: SyncState = 'checking'
  let generation = 0
  let running = false
  let again = false
  let stopped = false
  let stopAccount: (() => void) | undefined
  let pending: ReturnType<typeof setTimeout>
  let tabs: BroadcastChannel | undefined
  const status = (next: SyncState) => {
    state = next
    show(next)
  }
  const reset = () => {
    const wasConnected = connected
    generation++
    clearTimeout(pending)
    running = again = connected = claimed = false
    status('checking')
    file.reset(wasConnected)
  }
  const serialize = (content: object) => JSON.stringify({ version: 1, [file.field]: content })
  const read = async (fs: Client['fs']) => {
    try {
      const { data, updatedAt } = await bounded(fs.readFileSealed(file.path))
      // A larger one cannot come from Tally.
      if (!updatedAt || data.length > 4 * 1024 * 1024) throw Error('Invalid file')
      const stored = JSON.parse(new TextDecoder().decode(data))
      const value = stored?.version === 1 && stored[file.field]
      if (!plainObject(value)) throw Error('Unsupported file')
      return { updatedAt, value: file.parse(value) }
    } catch (error) {
      if (!fs.isNotFound(error)) throw error
    }
  }
  const reconcile = async ({ fs, account }: Client, token: number) => {
    const available = await fs.availability()
    if (token !== generation) return
    if (available === 'unknown') return status('offline')
    if (available === 'disconnected') {
      if (connected) reset()
      file.nobody?.()
      return status('device')
    }
    connected = true
    if (file.claim && !claimed) {
      const id = (await bounded(account.info()))?.id
      if (token !== generation) return
      if (!id) return status('offline')
      file.claim(id)
      claimed = true
    }
    const access = await bounded(fs.encryption())
    if (token !== generation) return
    if (!access.unlocked) return status('locked')
    for (let attempt = 0; attempt < 3; attempt++) {
      const remote = await read(fs)
      if (token !== generation) return
      const next = file.merge(remote?.value)
      const content = serialize(file.content(next))
      if (content !== serialize(remote ? file.content(remote.value) : {})) {
        try {
          // FKN pins the account synchronously on every call. No await between the generation check and this write.
          await bounded(fs.promises.writeFile(file.path, content, { ifUpdatedAt: remote?.updatedAt ?? null }))
        } catch (error) {
          if (token !== generation) return
          if (fs.isConflict(error) && attempt < 2) continue
          throw error
        }
        if (token !== generation) return
        tabs?.postMessage(null)
      }
      file.saved(next)
      return status(file.dirty() ? 'saving' : 'synced')
    }
  }
  const refresh = async (): Promise<void> => {
    if (stopped) return
    if (!client) return start()
    if (running) { again = true; return }
    const token = generation
    running = true
    try {
      await reconcile(client, token)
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
  let starting: Promise<void> | undefined
  const connect = async () => {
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
    starting = undefined
  }
  const start = () => starting ??= connect()
  const events = new AbortController()
  const { signal } = events
  const visible = () => { if (!document.hidden) void refresh() }
  const flush = () => {
    if (connected && file.dirty()) {
      clearTimeout(pending)
      void refresh()
    }
  }
  try {
    // Tabs of this browser tell each other about a save.
    tabs = new BroadcastChannel('tally.' + file.field)
    tabs.onmessage = visible
  } catch { /* A blocked channel can still refresh when the tab becomes visible. */ }
  document.addEventListener('visibilitychange', () => document.hidden ? flush() : visible(), { signal })
  window.addEventListener('pagehide', flush, { signal })
  window.addEventListener('focus', visible, { signal })
  window.addEventListener('online', visible, { signal })
  const interval = setInterval(() => { if (state !== 'device' && (!document.hidden || file.dirty())) void refresh() }, 60_000)
  void start()
  return {
    connected: () => connected,
    refresh,
    /** Something changed here. It is saved shortly, together with what follows right behind it. */
    changed() {
      if (state === 'device' || state === 'locked') return
      if (connected && state !== 'checking') status('saving')
      clearTimeout(pending)
      pending = setTimeout(refresh, 350)
    },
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
    },
  }
}
