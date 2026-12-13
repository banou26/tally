import { useEffect, useState } from 'preact/hooks'
import type { Session } from './auth'
import { catalog, shortcuts } from './catalog'
import type { Catalog, Selection } from './catalog'
import type { Channel, Listing } from './twitch'
import { channels } from './twitch'

/** Navigation outside the media player. A private media link can never be a search route. */
export type View = { kind: 'home' | 'browse' | 'live' | 'following' } | { kind: 'search', query: string } | { kind: 'game', slug: string }

export const viewOf = (hash: string): View | undefined => {
  if (!hash || hash === '#/') return { kind: 'home' }
  if (hash === '#/directory') return { kind: 'browse' }
  if (hash === '#/directory/all') return { kind: 'live' }
  if (hash === '#/following') return { kind: 'following' }
  if (hash.startsWith('#/search?')) {
    const query = new URLSearchParams(hash.slice(9)).get('term')?.trim()
    if (query && query.length <= 100 && !/[:/?&=]/.test(query)) return { kind: 'search', query }
  }
  if (hash.startsWith('#/directory/game/')) {
    try {
      const slug = decodeURIComponent(hash.slice(17))
      if (slug && slug.length <= 130 && !/[/?#]/.test(slug)) return { kind: 'game', slug }
    } catch { return }
  }
}

export const categoryLink = (slug: string) => '#/directory/game/' + encodeURIComponent(slug)
export const searchLink = (query: string) => '#/search?' + new URLSearchParams({ term: query.trim() })

/** Prefer the attached page's selection, filling in public fields without changing its order. */
export const enrich = (rows: Channel[], extra: Channel[]) => {
  const details = new Map(extra.map(row => [row.login, row]))
  return rows.map(row => {
    const more = details.get(row.login)
    if (!more) return row
    return {
      ...more, ...row, live: row.live || more.live, title: row.title || more.title,
      game: row.game || more.game, viewers: row.viewers || more.viewers,
      thumbnail: row.thumbnail || more.thumbnail, avatar: row.avatar || more.avatar,
    }
  })
}

const empty: Catalog = { channels: [], games: [], shortcuts: [] }
type Page = { key: string, data?: Catalog, failed?: boolean, denied?: boolean }

/** Keep the public shelves for the current tab. A pending response cannot replace a newer search. */
export const useDirectory = (view: View | undefined, session: Session | undefined, expire: () => void) => {
  const [home, setHome] = useState<Catalog>()
  const [page, setPage] = useState<Page>()
  const [lists, setLists] = useState<Partial<Record<'live' | 'following', Channel[]>>>({})
  const [attempt, setAttempt] = useState(0)
  const key = view && JSON.stringify(view)
  useEffect(() => {
    if (!session) {
      setLists({})
      setPage(undefined)
    }
  }, [session])
  useEffect(() => {
    if (!view || !key || (view.kind === 'following' && !session)) return
    const controller = new AbortController()
    const signal = controller.signal
    setPage(undefined)
    const load = async () => {
      const listing: Listing | undefined = view.kind === 'following' ? { kind: 'following' }
        : view.kind === 'search' ? view : view.kind === 'live' || view.kind === 'home' ? { kind: 'live' } : undefined
      const selection: Selection = view.kind === 'game' || view.kind === 'search' ? view : { kind: 'home' }
      // The private Following view is read by Twitch. No account information enters the public query.
      if (session && listing) {
        const rows = await channels(session, listing, signal)
        if (signal.aborted || session.signal.aborted) return
        const kind = listing.kind
        if (kind !== 'search') setLists(old => ({ ...old, [kind]: rows }))
        setPage({ key, data: { ...empty, channels: rows } })
        if (listing.kind === 'following') return
        try {
          const extra = await catalog(selection, signal)
          if (signal.aborted || session.signal.aborted) return
          if (selection.kind === 'home') setHome(extra)
          const merged = enrich(rows, [...extra.channels, ...extra.shortcuts])
          setPage({ key, data: { ...extra, channels: merged } })
          if (kind === 'live') setLists(old => ({ ...old, live: merged }))
        } catch { /* The connected list is usable without public metadata. */ }
      } else {
        const data = await catalog(selection, signal)
        if (signal.aborted) return
        if (selection.kind === 'home') setHome(data)
        setPage({ key, data })
      }
    }
    void load().catch(error => {
      if (signal.aborted || session?.signal.aborted) return
      if (session && error?.status === 401) return expire()
      if (!session && (view.kind === 'home' || view.kind === 'live' || view.kind === 'browse')) setHome(undefined)
      setPage({ key, failed: true, denied: error?.status === 403 })
    })
    return () => controller.abort()
  }, [key, session, attempt])
  const present = page?.key === key ? page : undefined
  const data = present?.data ?? (!session && ['home', 'browse', 'live'].includes(view?.kind ?? '') ? home : undefined)
  const guest = home?.shortcuts?.length ? home.shortcuts : shortcuts
  const rail = session ? lists : { live: home?.channels }
  return {
    data, rail, guest, pending: !!view && !present, failed: present?.failed, denied: present?.denied,
    retry: () => setAttempt(n => n + 1),
    games: [...new Map([...data?.games ?? [], ...home?.games ?? []].map(game => [game.slug, game])).values()],
    known: [...(lists.following ?? []), ...(lists.live ?? []), ...(page?.data?.channels ?? []), ...guest, ...(home?.channels ?? [])],
  }
}

/** Collect real viewer counts, tags and badge artwork separately from the playback path. */
export const useChannel = (login?: string, rail = false) => {
  const [result, setResult] = useState<{ login: string, data: Catalog }>()
  useEffect(() => {
    if (!login) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    let initial = true
    let loading = false
    const load = async () => {
      clearTimeout(timer)
      if (signal.aborted || document.hidden || loading) return
      loading = true
      try {
        const data = await catalog({ kind: 'channel', login, badges: initial, rail }, signal)
        if (signal.aborted) return
        initial = false
        setResult(old => ({ login, data: { ...data, badges: data.badges ?? (old?.login === login ? old.data.badges : undefined) } }))
      } catch { /* Cards and the watch page also supply channel details. */ }
      loading = false
      if (!signal.aborted) timer = setTimeout(load, 90_000)
    }
    document.addEventListener('visibilitychange', load, { signal })
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [login, rail])
  return result?.login === login ? result?.data : undefined
}
