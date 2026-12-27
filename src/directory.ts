import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { asking, retryAccess, type Session } from './auth'
import { broadcastMonth } from './broadcasts'
import { availableSearch, catalog, clipDetails, expandCatalog, languageCatalog, mergeCatalog, videoDetails } from './catalog'
import type { Catalog, MediaDetails, Selection } from './catalog'
import { useCollection } from './collection'
import { matchesLanguage } from './discovery-filters'
import type { Target } from './routes'
import type { Channel, Listing } from './twitch'
import { channels, followingTabs } from './twitch'
import { accountRail, appendFollowing, followingPage, liveTab, oldAfter, type AccountRail, type FollowingPage } from './following'

// Timeline is a Tally view, with no corresponding path on Twitch.
const { overview, live, ...otherViews } = followingTabs
export const followingViews = { overview, live, timeline: 'Timeline', ...otherViews }
export type FollowingView = keyof typeof followingViews

/** Navigation outside the media player. A private media link can never be a search route. */
export type View = { kind: 'home' | 'browse' } | { kind: 'live', small?: boolean } | { kind: 'following', tab: FollowingView } |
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
    if (Object.hasOwn(followingViews, tab)) return { kind: 'following', tab: tab as FollowingView }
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

/** The newest answer decides who is live. Unless it is whole, it says nothing about the channels it leaves out.
 * Rows keep their places, so that none moves away from under the pointer. Only a page that the viewer opens starts
 * again from Twitch's own list, in its order and without the channels that they no longer follow. */
export const newest = ({ follows, whole }: AccountRail, before: Channel[] = [], fresh = false): Channel[] => {
  if (!follows) return before
  const known = new Map(before.map(row => [row.login, whole && row.live ?
    { login: row.login, name: row.name, avatar: row.avatar, verified: row.verified, live: false, viewers: '', title: '', game: '', thumbnail: '' } : row]))
  const listed = new Map(follows.map(row => {
    const old = before.find(item => item.login === row.login)
    return [row.login, { ...row, avatar: row.avatar || old?.avatar, ...(row.live && old && {
      title: row.title || old.title, game: row.game || old.game, thumbnail: row.thumbnail || old.thumbnail,
    }) }]
  }))
  if (fresh) return [...listed.values(), ...[...known.values()].filter(row => row.live && !listed.has(row.login))]
  // A Map keeps the place of a key that it already has.
  return [...new Map([...known, ...listed]).values()]
}

const empty: Catalog = { channels: [], games: [] }
const freshFor = 30_000
type Page = {
  key: string, owner?: Session, data?: Catalog, following?: FollowingPage,
  failed?: boolean, denied?: boolean, loadingMore?: boolean, partial?: boolean,
}
type AccountLists = {
  owner: Session, avatar?: string, live?: Channel[], following?: Channel[], members?: Channel[], stories?: AccountRail['stories'],
  /** Once everybody who is live was known, the next one to appear has just started. */
  whole?: boolean, started?: string[],
}

// Home, Browse, Live and the Timeline sidebar use the same anonymous catalog. Share a pending
// read as well as a fresh result. Leaving these views cancels the request,
// and a failed read must never be reused by Retry.
const useHomeCatalog = (visible: boolean) => {
  const pending = useRef<{ at: number, stop: AbortController, data: Promise<Catalog> } | undefined>(undefined)
  useLayoutEffect(() => {
    if (!visible) return
    return () => {
      pending.current?.stop.abort()
      pending.current = undefined
    }
  }, [visible])
  return () => {
    const previous = pending.current
    const at = Date.now()
    if (previous && at - previous.at < freshFor) return previous.data
    previous?.stop.abort()
    const stop = new AbortController()
    const data = catalog({ kind: 'home' }, stop.signal)
    pending.current = { at, stop, data }
    const forget = () => { if (pending.current?.data === data) pending.current = undefined }
    void data.then(result => { if (result.liveUnavailable) forget() }, forget)
    return data
  }
}

/** A session owns its cards. Never expose the last viewer's rows while another view is loading. */
export const useDirectory = (view: View | undefined, session: Session | undefined, expire: () => void, restoring = false, alerts = false,
  watched?: string) => {
  const homeView = view?.kind === 'home' || view?.kind === 'browse' || (view?.kind === 'live' && !view.small)
  const timeline = view?.kind === 'following' && view.tab === 'timeline'
  const readHome = useHomeCatalog(homeView || timeline)
  const [home, setHome] = useState<Catalog>()
  const [page, setPage] = useState<Page>()
  const recent = useRef(new Map<string, { at: number, page: Page }>())
  const [account, setAccount] = useState<AccountLists>()
  const { languages } = useCollection().settings
  const [shelf, setShelf] = useState<{ key: string, data?: Catalog }>()
  const [request, setRequest] = useState<{ more?: FollowingPage['next'], key?: string }>({})
  const [expanding, setExpanding] = useState<{ key: string, loading?: boolean, failed?: boolean }>()
  const expandAbort = useRef<AbortController | undefined>(undefined)
  const directoryAbort = useRef<AbortController | undefined>(undefined)
  const key = view && JSON.stringify(view)
  const expandKey = key ? (session ? '1:' : '0:') + key + ':' + languages.join(',') : ''
  const visible = page?.owner === session ? page : undefined
  // Use the last complete screen only while revalidating the same view and
  // viewer. No search terms, partial lists or media addresses are cached.
  const cached = key ? recent.current.get(key) : undefined
  const retained = cached && cached.page.owner === session && !session?.signal.aborted &&
    Date.now() - cached.at < freshFor ? cached.page : undefined
  const present = visible?.key === key ? visible : retained
  const lists = account?.owner === session ? account : undefined
  // When the list of followed channels was last complete. After a no Tally does not ask again by itself.
  const checked = useRef(0)
  const looking = useRef<AbortController | undefined>(undefined)
  const refused = () => {
    recent.current.clear()
    checked.current = Infinity
    setAccount(undefined)
  }
  // Hydrate account avatar, stories and sidebar follows without requiring a channel follow state.
  const hydrateAccount = (reading: AccountRail, patch?: Partial<AccountLists>, fresh = false) => {
    if (!session || session.signal.aborted) return
    if (reading.whole) checked.current = Date.now()
    // After a no and then a yes the clock runs again.
    else if (checked.current === Infinity) checked.current = 0
    setAccount(previous => {
      const old = previous?.owner === session ? previous : undefined
      const before = old?.following
      const following = reading.follows ? newest(reading, before, fresh) : before
      const started = following?.filter(row => row.live && (old?.started?.includes(row.login) ||
        old?.whole && !before?.some(item => item.live && item.login === row.login))).map(row => row.login)
      return { ...old, owner: session, avatar: reading.avatar ?? old?.avatar, following, started,
        whole: old?.whole || reading.whole, stories: 'stories' in reading ? reading.stories : old?.stories, ...patch }
    })
  }
  /** Look who is live now. This opens a page of Twitch, so it needs a viewer who comes back or asks, never a timer. */
  const check = () => {
    if (!session || document.hidden || asking() || Date.now() - checked.current < oldAfter) return
    checked.current = Date.now()
    looking.current = new AbortController()
    void followingPage(session, 'live', AbortSignal.any([session.signal, looking.current.signal]), 0, undefined, hydrateAccount, Infinity).then(
      page => hydrateAccount(liveTab(page)),
      error => {
        if (error?.status === 401) expire()
        if (error?.status === 403) refused()
      })
  }
  useEffect(() => {
    if (!session) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const back = () => {
      clearTimeout(timer)
      // Chat looks by itself while a stream plays, in the page it has open.
      if (!document.hidden) timer = setTimeout(check, view ? 0 : 10_000)
    }
    document.addEventListener('visibilitychange', back)
    return () => { document.removeEventListener('visibilitychange', back); clearTimeout(timer) }
  }, [session, !view])
  useEffect(() => {
    if (!alerts) return
    check()
    return () => setAccount(old => old && { ...old, started: undefined })
  }, [alerts])
  // The stream in front of the viewer is no news.
  useLayoutEffect(() => {
    if (!watched || !account?.started?.includes(watched)) return
    setAccount(old => old && { ...old, started: old.started?.filter(login => login !== watched) })
  }, [watched, account?.started])

  useLayoutEffect(() => {
    expandAbort.current?.abort()
    expandAbort.current = undefined
    setExpanding(undefined)
  }, [expandKey])

  useLayoutEffect(() => {
    recent.current.clear()
    checked.current = 0
    setAccount(undefined)
    setPage(undefined)
  }, [session])

  useLayoutEffect(() => {
    if (!view || !key || (view.kind === 'following' && !session)) return
    const controller = new AbortController()
    directoryAbort.current = controller
    const signal = controller.signal
    const cancelled = () => signal.aborted || session?.signal.aborted
    if (restoring) {
      // The guest catalog needs no account data. Never start a search or
      // render public rows in Following while Twitch is checking the viewer.
      if (homeView) void readHome().then(data => { if (!cancelled()) setHome(data) }, () => {})
      return () => controller.abort()
    }
    let prior = request.key === key && request.more && present?.following?.next === request.more ? present.following : undefined
    const show = (state: Omit<Page, 'key' | 'owner'>) => {
      if (cancelled() || state.partial && retained) return
      const next = { key, owner: session, ...state }
      const cache = recent.current
      if (state.failed) cache.delete(key)
      else if (!state.partial && !state.loadingMore && view.kind !== 'search' &&
        (view.kind === 'following' || view.kind === 'game' || session && (view.kind === 'home' || view.kind === 'live'))) {
        cache.delete(key)
        if (cache.size >= 8) cache.delete(cache.keys().next().value!)
        cache.set(key, { at: Date.now(), page: next })
      }
      setPage(next)
    }
    const remember = (rail: AccountRail, patch?: Partial<AccountLists>, fresh = false) => {
      if (!cancelled()) hydrateAccount(rail, patch, fresh)
    }
    const onSidebar = (rail: AccountRail) => remember(rail, undefined, true)
    if (prior) show({ following: prior, loadingMore: true })
    else setPage(retained)

    const load = async () => {
      if (view.kind === 'live' && view.small) {
        // This public shelf owns its audience-sorted read. Keep the Browse matches on screen.
        show({ data: home ?? empty })
        return
      }
      if (view.kind === 'following') {
        if (!session) return
        if (view.tab === 'timeline') {
          let general = !lists?.live?.length ? readHome().catch(() => undefined) : undefined
          await broadcastMonth(session, signal, prior, (following, loadingMore) => {
            if (cancelled()) return
            if (!prior) {
              onSidebar(following.account)
              if (!following.account.follows) check()
            }
            // Keep a pending public sidebar read across a manual continuation.
            void general?.then(list => { if (list?.channels.length) remember({}, { live: list.channels }) })
            general = undefined
            // Retry continues at the last good cursor without resetting the calendar or filters.
            prior = following
            show({ following, loadingMore })
          })
          return
        }
        const after = prior?.next
        const next = await followingPage(session, view.tab, signal, typeof after === 'number' ? after : 0,
          following => show({ following, partial: true }), onSidebar)
        if (cancelled()) return
        const data = prior ? appendFollowing(prior, next) : next
        if (view.tab === 'live') remember(liveTab(data))
        if (view.tab === 'channels') remember({}, { members: data.channels })
        if (view.tab === 'overview' && !data.account.follows) remember({ follows: data.channels })
        show({ following: data })
        return
      }
      const listing: Listing | undefined = view.kind === 'search' ? view :
        view.kind === 'live' || view.kind === 'home' ? { kind: 'live' } : undefined
      const selection: Selection = view.kind === 'game' || view.kind === 'search' ? view : { kind: 'home' }
      const publicPage = async () => {
        if (selection.kind !== 'search') return selection.kind === 'home' ? readHome() : catalog(selection, signal)
        const found = await catalog(selection, signal).catch(error => { if (cancelled()) throw error })
        // Without its list of people, find the typed channel another way and keep whatever Twitch did answer.
        if (found?.publicMatches) return found
        const nearby = await availableSearch(selection.query, home, signal)
        return { ...nearby, liveMatches: found?.liveMatches,
          games: [...new Map([...found?.games ?? [], ...nearby.games].map(game => [game.slug, game])).values()] }
      }
      if (session && listing) {
        // The public Home query contains no account data. Start it alongside
        // the private list, keeping search behind the chosen account read.
        const homeRead = listing.kind === 'live' ? publicPage().catch(() => undefined) : undefined
        const { channels: found, account: rail }: { channels: Channel[], account: AccountRail } = await channels(session, listing, signal, accountRail,
          channels => show({ data: { ...empty, channels }, partial: true }), onSidebar).catch(async error => {
          // A refusal or an ended session is an answer. A page that did not load is not.
          if (error?.status || !(await homeRead)?.channels.length) throw error
          return { channels: [], account: {} }
        })
        // Twitch's own page can come without a single channel, too. The public ones are better than none.
        const rows = found.length ? found : (await homeRead)?.channels ?? []
        if (cancelled()) return
        if (listing.kind === 'live') {
          remember({}, { live: rows })
          // Twitch's sidebar starts with twelve channels.
          if (rail.follows && !rail.whole) check()
        }
        // The public lists still have to add games and streams to a search.
        show({ data: { ...empty, channels: rows }, partial: listing.kind === 'search' })
        try {
          // Never add followed logins, private video history or account fields to the public query.
          const extra = await (homeRead ?? publicPage())
          if (cancelled() || !extra) return
          if (selection.kind === 'home') setHome(extra)
          const merged = enrich(rows, [...extra.channels, ...extra.liveMatches ?? []])
          show({ data: { ...extra, channels: merged } })
          if (listing.kind === 'live') remember({}, { live: merged })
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
      if (error?.status === 403) refused()
      show({ failed: true, denied: error?.status === 403, following: error?.status === 403 ? undefined : prior })
    })
    return () => controller.abort()
  }, [key, session, request, restoring])
  // Browse and the smaller rooms are the same for everybody. Twitch chooses the channels of Home and Live
  // for each viewer, and before those arrive the public ones would only flash by.
  const chosen = view?.kind === 'home' || (view?.kind === 'live' && !view.small)
  const open = chosen ? !session && !restoring : view?.kind === 'browse' || view?.kind === 'live'
  const base = present?.data ?? (open ? home : undefined)
  const filter = (chosen || view?.kind === 'game') && languages.length && !present?.denied ? languages : undefined
  const wanted = filter && key + ':' + filter.join(',')
  const selected = shelf?.key === wanted ? shelf : undefined
  useEffect(() => {
    if (!filter || !wanted) return
    const controller = new AbortController()
    const slug = view?.kind === 'game' ? view.slug : undefined
    const show = (data?: Catalog) => {
      if (!controller.signal.aborted) setShelf({ key: wanted, data })
    }
    void languageCatalog(filter, slug, controller.signal).then(show, () => show())
    return () => controller.abort()
  }, [wanted, request])

  // Keep local matches during a refresh. The public service can include recommendations in other languages.
  const matches = filter && (present || open) ? [...new Map([...base?.channels ?? [], ...selected?.data?.channels ?? []]
    .map(row => [row.login, row])).values()].filter(row => matchesLanguage(row, filter, !!session)) : undefined
  const data = matches ? { ...base ?? selected?.data ?? empty, channels: matches, moreStreams: selected?.data?.moreStreams } : base
  const pending = matches ? !selected && !matches.length : !!view && !present
  // The first read supplies both the sidebar and local suggestions. Keep known rows on later reads.
  const loadingLists = restoring || (pending && !data && !lists && (!!session || (!home && view?.kind !== 'following')))
  const rail = session ? { live: lists?.live, following: lists?.following, members: lists?.members } : { live: home?.channels }
  const following = present?.following
  const members = [...lists?.following ?? [], ...lists?.members ?? []]
  // A channel-specific result supersedes a partial or stale directory, in both directions.
  const reconcile = (row: Channel, followed: boolean) => {
    if (!session || session.signal.aborted) return
    // A look that began before still has the channel.
    if (!followed) looking.current?.abort()
    recent.current.clear()
    setAccount(previous => {
      const old = previous?.owner === session ? previous : undefined
      const without = (rows: Channel[]) => rows.filter(item => item.login !== row.login)
      const source = old?.following ?? []
      const following = !followed ? without(source) : source.some(item => item.login === row.login) ?
        source.map(item => item.login === row.login ? enrich([item], [row])[0]! : item) : [row, ...source]
      return { ...old, owner: session, following, members: followed ? old?.members : without(old?.members ?? []) }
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
        setShelf(old => old?.key === wanted && old?.data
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
    data, rail, following, avatar: lists?.avatar, reconcile, hydrateAccount,
    collaborations: home?.collaborations,
    stories: lists?.stories, started: alerts ? undefined : lists?.started,
    clearStoryHint: () => setAccount(old => old?.stories ? { ...old, stories: undefined } : old),
    revoke: () => {
      directoryAbort.current?.abort()
      refused()
      setPage(undefined)
    },
    isFollowing: (login?: string) => !!login && members.some(row => row.login === login),
    // Home would first be short and then grow, under the menu in which the viewer still picks languages.
    pending, loading: matches ? pending || !selected && view?.kind === 'home' : pending && !data, loadingLists,
    failed: matches ? !!selected && !selected.data && !matches.length : present?.failed, denied: present?.denied,
    partial: present?.partial, loadingMore: present?.loadingMore, more: () => setRequest({ key, more: following?.next }),
    hasMore, expanding: isExpanding, expandError, expand,
    retry: () => {
      if (present?.denied || checked.current === Infinity) {
        if (view?.kind === 'following' && view.tab === 'timeline') retryAccess(session, 'storage', 'evaluation')
        else retryAccess(session, 'storage')
      }
      setShelf(undefined)
      setRequest({})
    },
    games: [...new Map([...following?.games ?? [], ...data?.games ?? [], ...home?.games ?? []].map(game => [game.slug, game])).values()],
    known: [...members, ...matches ?? [], ...lists?.live ?? [], ...visible?.data?.channels ?? [], ...home?.channels ?? []],
  }
}

/** Collect real viewer counts, tags and badge artwork separately from the playback path. */
export const useChannel = (login?: string, rail = false, paused = false) => {
  const [result, setResult] = useState<{ login: string, data: Catalog }>()
  useEffect(() => {
    if (!login || paused) return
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
  }, [login, rail, paused])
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
    // Nothing public to show is an answer too.
    const show = (data: MediaDetails = {}) => { if (!controller.signal.aborted) setResult({ key, data }) }
    void request.then(show, () => show())
    return () => controller.abort()
  }, [key])
  return key && result?.key === key ? result.data : undefined
}
