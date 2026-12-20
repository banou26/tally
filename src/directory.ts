import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Session } from './auth'
import { availableSearch, catalog, clipDetails, expandCatalog, languageCatalog, mergeCatalog, shortcuts, videoDetails } from './catalog'
import type { Catalog, MediaDetails, Selection } from './catalog'
import type { Target } from './routes'
import type { Channel, Listing, FollowingTab } from './twitch'
import { channels, followingTabs } from './twitch'
import { accountRail, appendFollowing, followingPage, type AccountRail, type FollowingPage } from './following'

/** Navigation outside the media player. A private media link can never be a search route. */
export type View = { kind: 'home' | 'browse' } | { kind: 'live', small?: boolean } | { kind: 'following', tab: FollowingTab } |
  { kind: 'search', query: string } | { kind: 'game', slug: string } | { kind: 'clips', tab: 'created' | 'channel' }

export const viewOf = (hash: string): View | undefined => {
  if (!hash || hash === '#/') return { kind: 'home' }
  if (hash === '#/directory') return { kind: 'browse' }
  if (hash === '#/directory/all') return { kind: 'live' }
  if (hash === '#/directory/small') return { kind: 'live', small: true }
  if (hash === '#/clips/created') return { kind: 'clips', tab: 'created' }
  if (hash === '#/clips/channel') return { kind: 'clips', tab: 'channel' }
  if (hash === '#/following') return { kind: 'following', tab: 'overview' }
  if (hash.startsWith('#/following/')) {
    const tab = hash.slice('#/following/'.length)
    if (Object.hasOwn(followingTabs, tab)) return { kind: 'following', tab: tab as FollowingTab }
  }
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

/** Read only the viewer's own continuation shelf, on demand from Library. */
export const readResume = async (session: Session, signal: AbortSignal) => {
  const page = await followingPage(session, 'videos', signal)
  return page.videos.filter(item => item.continueWatching && item.target.seconds > 0)
}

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
type Page = {
  key: string, owner?: Session, data?: Catalog, following?: FollowingPage,
  failed?: boolean, denied?: boolean, loadingMore?: boolean,
}
type AccountLists = {
  owner: Session, avatar?: string, live?: Channel[], following?: Channel[], members?: Channel[], stories?: AccountRail['stories'],
}

/** A session owns its cards. Never expose the last viewer's rows while another view is loading. */
export const useDirectory = (view: View | undefined, session: Session | undefined, expire: () => void, restoring = false) => {
  const [home, setHome] = useState<Catalog>()
  const [page, setPage] = useState<Page>()
  const [account, setAccount] = useState<AccountLists>()
  const [languages, setLanguages] = useState<string[]>([])
  const [shelf, setShelf] = useState<{ key: string, languages: string[], data?: Catalog }>()
  const [request, setRequest] = useState<{ more?: number }>({})
  const [expanding, setExpanding] = useState<{ key: string, loading?: boolean, failed?: boolean }>()
  const expandAbort = useRef<AbortController | undefined>(undefined)
  const key = view && JSON.stringify(view)
  const expandKey = key ? (session ? '1:' : '0:') + key + ':' + languages.join(',') : ''
  const visible = page?.owner === session ? page : undefined
  const present = visible?.key === key ? visible : undefined
  const lists = account?.owner === session ? account : undefined

  useLayoutEffect(() => {
    expandAbort.current?.abort()
    expandAbort.current = undefined
    setExpanding(undefined)
  }, [expandKey])

  useLayoutEffect(() => {
    setAccount(undefined)
    setPage(undefined)
  }, [session])

  useEffect(() => {
    if (restoring || !view || !key || (view.kind === 'following' && !session)) return
    const controller = new AbortController()
    const signal = controller.signal
    const cancelled = () => signal.aborted || session?.signal.aborted
    const prior = request.more && present?.following?.next === request.more ? present.following : undefined
    const show = (state: Omit<Page, 'key' | 'owner'>) => {
      if (!cancelled()) setPage({ key, owner: session, ...state })
    }
    const remember = (rail: AccountRail, patch: Partial<AccountLists>) => {
      if (!session || cancelled()) return
      setAccount(old => ({ ...(old?.owner === session ? old : undefined), owner: session, stories: rail.stories,
        ...(rail.avatar && { avatar: rail.avatar }), ...(rail.follows && { following: rail.follows }), ...patch }))
    }
    if (prior) show({ following: prior, loadingMore: true })
    else setPage(undefined)

    const load = async () => {
      if (view.kind === 'live' && view.small) {
        // This public shelf owns its audience-sorted read. Keep the Browse matches on screen.
        show({ data: home ?? empty })
        return
      }
      if (view.kind === 'following') {
        if (!session) return
        const next = await followingPage(session, view.tab, signal, prior?.next)
        if (cancelled()) return
        const data = prior ? appendFollowing(prior, next) : next
        const patch: Partial<AccountLists> = {}
        if (view.tab === 'live') patch.following = data.channels
        if (view.tab === 'channels') patch.members = data.channels
        if (view.tab === 'overview' && !data.account.follows) patch.following = data.channels
        remember(data.account, patch)
        show({ following: data })
        return
      }
      const listing: Listing | undefined = view.kind === 'search' ? view :
        view.kind === 'live' || view.kind === 'home' ? { kind: 'live' } : undefined
      const selection: Selection = view.kind === 'game' || view.kind === 'search' ? view : { kind: 'home' }
      const publicPage = async () => {
        try {
          return await catalog(selection, signal)
        } catch (error) {
          if (selection.kind !== 'search' || cancelled()) throw error
          return availableSearch(selection.query, home, signal)
        }
      }
      if (session && listing) {
        const { channels: rows, account: rail } = await channels(session, listing, signal, accountRail)
        if (cancelled()) return
        remember(rail, listing.kind === 'live' ? { live: rows } : {})
        show({ data: { ...empty, channels: rows } })
        try {
          // Never add followed logins, private video history or account fields to the public query.
          const extra = await publicPage()
          if (cancelled()) return
          if (selection.kind === 'home') setHome(extra)
          const merged = enrich(rows, [...extra.channels, ...extra.shortcuts])
          show({ data: { ...extra, channels: merged } })
          if (listing.kind === 'live') remember(rail, { live: merged })
        } catch { /* The attached list remains usable if public metadata is unavailable. */ }
      } else {
        const data = await publicPage()
        if (cancelled()) return
        if (selection.kind === 'home') setHome(data)
        show({ data })
      }
    }
    void load().catch(error => {
      if (cancelled()) return
      if (session && error?.status === 401) return expire()
      if (!session && (view.kind === 'home' || view.kind === 'live' || view.kind === 'browse')) setHome(undefined)
      if (error?.status === 403) setAccount(undefined)
      show({ failed: true, denied: error?.status === 403, following: error?.status === 403 ? undefined : prior })
    })
    return () => controller.abort()
  }, [key, session, request, restoring])
  const base = present?.data ?? (!session && ['home', 'browse', 'live'].includes(view?.kind ?? '') ? home : undefined)
  const filter = (view?.kind === 'game' || (view?.kind === 'live' && !view.small)) && languages.length && !present?.denied ? languages : undefined
  const selected = filter && shelf?.key === key && shelf?.languages === filter ? shelf : undefined
  useEffect(() => {
    if (!key || !filter) return
    const controller = new AbortController()
    const slug = view?.kind === 'game' ? view.slug : undefined
    const show = (data?: Catalog) => {
      if (!controller.signal.aborted) setShelf({ key, languages: filter, data })
    }
    void languageCatalog(filter, slug, controller.signal).then(show, () => show())
    return () => controller.abort()
  }, [filter, key])

  // Keep local matches during a refresh. The public service can include recommendations in other languages.
  const matches = filter && [...new Map([...base?.channels ?? [], ...selected?.data?.channels ?? []]
    .map(row => [row.login, row])).values()].filter(row => row.language && filter.includes(row.language))
  const data = matches ? { ...base ?? selected?.data ?? empty, channels: matches, moreStreams: selected?.data?.moreStreams } : base
  const pending = matches ? !selected && !matches.length : !!view && !present
  // The first read supplies both the sidebar and local suggestions. Keep known rows on later reads.
  const loadingLists = restoring || (pending && !data && !lists && (!!session || (!home && view?.kind !== 'following')))
  const guest = home?.shortcuts?.length ? home.shortcuts : loadingLists ? [] : shortcuts
  const rail = session ? { live: lists?.live, following: lists?.following, members: lists?.members } : { live: home?.channels }
  const following = present?.following
  const members = [...lists?.following ?? [], ...lists?.members ?? []]
  // Hydrate account avatar, stories and sidebar follows without requiring a channel follow state.
  const hydrateAccount = (reading: AccountRail) => {
    if (!session || session.signal.aborted) return
    setAccount(previous => {
      const old = previous?.owner === session ? previous : undefined
      const previousRows = old?.following ?? []
      const latest = reading.follows
      const shown = new Set(latest?.map(item => item.login))
      const following = latest
        ? [...enrich(latest, previousRows), ...previousRows.filter(item => !shown.has(item.login))]
        : old?.following
      return {
        ...old,
        owner: session,
        avatar: reading.avatar ?? old?.avatar,
        following,
        stories: 'stories' in reading ? reading.stories : old?.stories,
      }
    })
  }
  // A channel-specific result supersedes a partial or stale directory, in both directions.
  const reconcile = (row: Channel, followed: boolean, reading?: AccountRail) => {
    if (!session || session.signal.aborted) return
    setAccount(previous => {
      const old = previous?.owner === session ? previous : undefined
      const without = (rows: Channel[]) => rows.filter(item => item.login !== row.login)
      // The sidebar samples only the first twelve. Retain entries loaded through Show more.
      const previousRows = old?.following ?? []
      const latest = reading?.follows
      const shown = new Set(latest?.map(item => item.login))
      const source = latest ? [...enrich(latest, previousRows), ...previousRows.filter(item => !shown.has(item.login))] : previousRows
      const following = !followed ? without(source) : source.some(item => item.login === row.login) ?
        source.map(item => item.login === row.login ? enrich([item], [row])[0]! : item) : [row, ...source]
      return { ...old, owner: session, avatar: reading?.avatar ?? old?.avatar, following,
        stories: reading ? reading.stories : old?.stories,
        members: followed ? old?.members : without(old?.members ?? []) }
    })
  }
  const expandKind = view?.kind === 'browse' ? 'browse' : view?.kind === 'game' ? 'game' : undefined
  const hasMore = expandKind === 'browse' ? !!data?.moreGames : expandKind === 'game' ? !!data?.moreStreams : false
  const isExpanding = expanding?.key === expandKey && !!expanding.loading
  const expandError = expanding?.key === expandKey && !!expanding.failed
  const expand = () => {
    if (!expandKind || isExpanding || !expandKey || !key) return
    expandAbort.current?.abort()
    const controller = new AbortController()
    expandAbort.current = controller
    const targetKey = expandKey
    const pageKey = key
    const activeFilter = filter
    setExpanding({ key: targetKey, loading: true })
    const options = expandKind === 'game'
      ? { slug: (view as { kind: 'game', slug: string }).slug, languages: activeFilter }
      : {}
    void expandCatalog(expandKind, options, controller.signal).then(next => {
      if (controller.signal.aborted) return
      setExpanding({ key: targetKey })
      if (expandKind === 'game' && activeFilter) {
        setShelf(old => old?.key === pageKey && old.languages === activeFilter && old.data
          ? { ...old, data: mergeCatalog(old.data, next, 'game') } : old)
      } else {
        setPage(old => old?.key === pageKey && old.owner === session
          ? { ...old, data: mergeCatalog(old.data ?? data ?? empty, next, expandKind) } : { key: pageKey, owner: session, data: mergeCatalog(data ?? empty, next, expandKind) })
      }
    }, () => {
      if (!controller.signal.aborted) setExpanding({ key: targetKey, failed: true })
    })
  }
  return {
    data, rail, guest, following, avatar: lists?.avatar, reconcile, hydrateAccount, languages, setLanguages,
    stories: lists?.stories,
    clearStoryHint: () => setAccount(old => old?.stories ? { ...old, stories: undefined } : old),
    revoke: () => { setAccount(undefined); setPage(undefined) },
    isFollowing: (login?: string) => !!login && members.some(row => row.login === login),
    pending, loadingLists,
    failed: matches ? !!selected && !selected.data && !matches.length : present?.failed, denied: present?.denied,
    loadingMore: present?.loadingMore, more: () => setRequest({ more: following?.next }),
    hasMore, expanding: isExpanding, expandError, expand,
    retry: () => filter ? setLanguages([...filter]) : setRequest({}),
    games: [...new Map([...following?.games ?? [], ...data?.games ?? [], ...home?.games ?? []].map(game => [game.slug, game])).values()],
    known: [...members, ...matches ?? [], ...lists?.live ?? [], ...visible?.data?.channels ?? [], ...guest, ...home?.channels ?? []],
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

/** Load public metadata and badge artwork for VODs and clips outside live channel routes. */
export const useMediaDetails = (target?: Target) => {
  const key = target && target.kind !== 'live' ? target.kind + '/' + target.id : undefined
  const [result, setResult] = useState<{ key: string, data: MediaDetails }>()
  useEffect(() => {
    if (!target || target.kind === 'live' || !key) return
    const controller = new AbortController()
    const request = target.kind === 'video' ? videoDetails(target.id, controller.signal) : clipDetails(target.id, controller.signal)
    void request.then(data => {
      if (!controller.signal.aborted && data) setResult({ key, data })
    }, () => {})
    return () => controller.abort()
  }, [key])
  return key && result?.key === key ? result.data : undefined
}
