import type { Channel } from './twitch'
import { readBytes, responseHead } from './player/request'
import { languageCodes } from './collection'
import { desktopTwitch, targetOf } from './routes'
import { coStreamFields, readCoStream, type CoStream } from './co-stream'
import type { BroadcastRef } from './stream-together'

/** Public catalog metadata. Playback and account access remain separate. */
export type Category = { name: string, slug: string, cover: string, viewers: string, tags: string[] }
/** A public archive explicitly attached to the current broadcast, starting at a UTC second. */
export type LiveRecording = { id: string, start: number, seconds: number }
export type Catalog = {
  channels: Channel[], games: Category[], liveUnavailable?: boolean
  /** Only public catalog rows may supply logins for recording shelves. */
  publicMatches?: Channel[]
  /** Live streams a search found by title, category or tag. The channel's name need not match. */
  liveMatches?: Channel[]
  limited?: boolean
  related?: Category[]
  badges?: ReadonlyMap<string, { url: string, title: string }>
  profile?: Channel
  offline?: boolean
  /** Watch-only facts never add a broadcast to a public shelf. */
  watchStream?: { viewers: string, startedAt: string, recording?: LiveRecording }
  coStream?: CoStream
  collaborations?: BroadcastRef[]
  moreStreams?: boolean
  moreGames?: boolean
}
export type MediaDetails = {
  title?: string
  name?: string
  login?: string
  ownerId?: string
  avatar?: string
  color?: string
  verified?: boolean
  subscribable?: boolean
  game?: string
  gameSlug?: string
  views?: string
  date?: string
  duration?: number
  curator?: string
  thumbnail?: string
  chapters?: Chapter[]
  storyboardUrl?: string
  badges?: ReadonlyMap<string, { url: string, title: string }>
}
export type Selection = { kind: 'home' } | { kind: 'game', slug: string } | { kind: 'search', query: string }
  | { kind: 'channel', login: string, badges: boolean, rail: boolean }

/** Use only channel logins with Twitch's public thumbnail CDN. */
export const previewURL = (login: string, width = 640) =>
  'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + login + '-' + width + 'x' + width * 9 / 16 + '.jpg'

/** Cards are at most about 300 pixels wide. Let the browser take the half as heavy picture unless the screen is sharper. */
export const previewSizes = (thumbnail: string) => /\/live_user_\w+-640x360\.jpg$/.test(thumbnail) ? {
  srcSet: thumbnail.replace(/640x360\.jpg$/, '440x248.jpg 440w, ') + thumbnail + ' 640w',
  sizes: 'auto, (max-width: 560px) 100vw, 300px',
} : undefined

const profile = 'login displayName description profileImageURL(width: 70) primaryColorHex roles { isPartner isAffiliate }'
const game = 'name displayName slug boxArtURL(width: 188, height: 250)'
const cover = game + ' viewersCount tags(tagType: CONTENT) { localizedName }'
const stream = `viewersCount createdAt title type language isMature game { ${game} } freeformTags { name }`
const live = `edges { node { ${stream} collaborationViewersCount broadcaster { id ${profile} } } } pageInfo { hasNextPage }`
const details = `${profile} stream { ${stream} }`
const badgeFields = 'setID version title imageURL(size: DOUBLE)'
const recordingFields = 'archiveVideo { id createdAt status broadcastType lengthSeconds restriction { type } owner { login } }'
const views = {
  home: `query TallyHome {
    streams(first: 30) { ${live} }
    games(first: 30) { edges { node { ${cover} } } pageInfo { hasNextPage } }
    art: game(slug: "art") { ${cover} }
    music: game(slug: "music") { ${cover} }
    makers: game(slug: "makers-and-crafting") { ${cover} }
    dj: game(slug: "djs") { ${cover} }
  }`,
  game: `query TallyCategory($slug: String!) {
    game(slug: $slug) { ${cover} streams(first: 30) { ${live} } }
    games(first: 30) { edges { node { ${cover} } } }
  }`,
  // Twitch declines its combined search for every reader without an account. These lists still answer.
  search: `query TallySearch($query: String!, $tag: String!) {
    searchUsers(userQuery: $query, first: 20) { edges { node { ${details} } } }
    searchCategories(query: $query, first: 50) { edges { node { ${cover} } } }
    searchStreams(userQuery: $query, first: 30) { ${live} }
    tagged: streams(first: 30, options: { freeformTags: [$tag] }) { ${live} }
  }`,
  channel: `query TallyChannel($login: String!, $badges: Boolean!, $global: Boolean!, $rail: Boolean!) {
    user(login: $login) {
      id ${profile} createdAt followers { totalCount } bannerImageURL offlineImageURL stream {
        ${stream} collaborationViewersCount ${coStreamFields}
        ${recordingFields}
      }
      broadcastBadges @include(if: $badges) { ${badgeFields} }
    }
    badges @include(if: $global) { ${badgeFields} }
    streams(first: 12) @include(if: $rail) { ${live} }
  }`,
}

/** Only inside currentUser on the viewer's signed-in page. Twitch names at most a hundred. */
export const followedLiveField = `followedLiveUsers(first: 100) { edges { node {
    login displayName profileImageURL(width: 70) roles { isPartner isAffiliate } stream { ${stream} }
  } } }`
export const followedQuery = `query TallyFollowedLive { currentUser { id ${followedLiveField} } }`

type Badge = { setID: string, version: string, imageURL: string, title: string }
type Game = {
  name?: string, displayName?: string, slug?: string, boxArtURL?: string, viewersCount?: number
  tags?: { localizedName?: string }[]
}
type Broadcaster = {
  id?: string, login?: string, displayName?: string, description?: string, profileImageURL?: string,
  primaryColorHex?: string, bannerImageURL?: string, offlineImageURL?: string, roles?: { isPartner?: boolean, isAffiliate?: boolean }, stream?: Stream | null
  createdAt?: string, followers?: { totalCount?: number } | null
  broadcastBadges?: Badge[]
}
type Stream = {
  archiveVideo?: {
    id?: string, createdAt?: string, status?: string, broadcastType?: string,
    lengthSeconds?: number, restriction?: unknown, owner?: { login?: string }
  } | null
  collaborationViewersCount?: number | null
  costreamDetails?: unknown
  broadcaster?: Broadcaster, game?: Game, title?: string, viewersCount?: number, type?: string, isMature?: boolean,
  createdAt?: string, language?: string, freeformTags?: { name?: string }[]
}
type Rows<T> = { edges?: { node?: T }[], pageInfo?: { hasNextPage?: boolean } }
type Directory = {
  streams?: Rows<Stream>, games?: Rows<Game>, game?: Game & { streams?: Rows<Stream> },
  art?: Game, music?: Game, makers?: Game, dj?: Game
  searchUsers?: Rows<Broadcaster> | null, searchCategories?: Rows<Game> | null
  searchStreams?: Rows<Stream> | null, tagged?: Rows<Stream> | null
  badges?: Badge[]
  user?: Broadcaster & { broadcastBadges?: Badge[] }
}

const string = (value: unknown, limit = 140) => typeof value === 'string' ? value.trim().slice(0, limit) : ''
const image = (value?: string) => {
  const url = URL.parse(string(value, 512))
  return url?.origin === 'https://static-cdn.jtvnw.net' && !url.username && !url.password ? url.href : ''
}

/** "1 viewer" or "1200 viewers". Empty while the number is unknown. */
export const count = (value?: number) => value != null && Number.isSafeInteger(value) && value >= 0
  ? value + (value === 1 ? ' viewer' : ' viewers') : ''
/** Exclude age-restricted wagering categories from public recommendations and library lists. */
export const eligible = (category?: Pick<Game, 'slug'>) => !/casino|gambling|slots|poker|sports[- ]betting/i.test(category?.slug ?? '')

// Twitch shortens a number the way the browser does, each language with words of its own: "mil", "тыс.", "万".
// Below a billion no word has two sizes, so the language of a page does not matter. The longest comes first:
// Spanish "mil", a thousand, also begins Czech "mil.", a million.
let units: { word: string, size: number }[] | undefined
const readUnits = () => [...languageCodes, 'ZH_TW'].flatMap(code => {
  const short = new Intl.NumberFormat(code.replace('_', '-'), { notation: 'compact' })
  // Arabic has one word for 3,000 and another for 20,000.
  return [3e3, 2e4, 2e8].flatMap(size => {
    const [, number, word] = /(\d+)\s*(\D+)$/.exec(short.format(size)) ?? []
    return word ? { word, size: size / Number(number) } : []
  })
}).sort((a, b) => b.word.length - a.word.length)

/** Reads "1.2K viewers", "1,2 mil espectadores", "51 411 зрителей" or "5.1万人の視聴者". Undefined for a text without a number. */
export const viewerCount = (value: string) => {
  const match = /(\d[\d.,\s]*)(.*)/.exec(value)
  // Arabic has words for one and for two.
  if (!match) return /واحد/.test(value) ? 1 : /مشاهدت?ان/.test(value) ? 2 : undefined
  const digits = match[1]!.trim().replace(/\D(?=\d{3}(?!\d))/g, '').replace(/\D/, '.')
  const rest = match[2]!
  units ??= readUnits()
  // "k" also begins "kijkers".
  const unit = units.find(({ word }) => rest.startsWith(word) && !/^\p{Ll}/u.test(rest.slice(word.length)))
  return Math.round(Number(digits) * (unit?.size ?? 1))
}

/** Short counts in cards, with the original upstream text available to assistive technology. */
export const compactCount = (value: string) => {
  const n = Number(value.split(' ')[0])
  if (!Number.isFinite(n) || n < 1000) return value.split(' ')[0]!
  return n >= 1e6 ? Number((n / 1e6).toFixed(1)) + 'M' : Number((n / 1000).toFixed(1)) + 'K'
}

const category = (item?: Game): Category[] => {
  const name = string(item?.displayName) || string(item?.name)
  const slug = string(item?.slug)
  const cover = image(item?.boxArtURL)
  const tags = item?.tags?.map(t => string(t?.localizedName, 55)).filter(Boolean) ?? []
  return name && slug && cover && eligible(item) ? [{ name, slug, cover, viewers: count(item?.viewersCount), tags }] : []
}
const channel = (user?: Broadcaster, video = user?.stream): Channel[] => {
  const login = string(user?.login).toLowerCase()
  if (targetOf(login)?.kind !== 'live' || !/^[a-z0-9_]{1,25}$/.test(login) || !eligible(video?.game)) return []
  const live = video != null && video.type === 'live'
  const language = string(video?.language).toUpperCase().replace('-', '_')
  const tint = string(user?.primaryColorHex)
  const offlineImage = image(user?.offlineImageURL)
  const banner = image(user?.bannerImageURL)
  const followers = user?.followers?.totalCount
  const tags = Array.isArray(video?.freeformTags) ? video.freeformTags.map(t => string(t?.name, 34)).filter(Boolean) : []
  return [{
    name: string(user?.displayName, 60) || login, login, live, thumbnail: live ? previewURL(login) : '',
    title: string(video?.title, 200), game: string(video?.game?.displayName) || string(video?.game?.name),
    viewers: live ? count(video?.viewersCount) : '', avatar: image(user?.profileImageURL),
    language: /^(?:[A-Z]{2}|ASL|ZH_HK|OTHER)$/.test(language) ? language : undefined,
    gameSlug: string(video?.game?.slug), tags: [...new Set(tags)].slice(0, 10),
    startedAt: string(video?.createdAt, 38), description: string(user?.description, 500),
    verified: user?.roles?.isPartner === true, color: /^[a-f\d]{6}$/i.test(tint) ? '#' + tint : undefined,
    mature: video?.isMature === true,
    ...(user?.id && /^[1-9]\d{0,19}$/.test(user.id) ? { id: user.id } : {}),
    ...(user?.roles ? { subscribable: user.roles.isPartner === true || user.roles.isAffiliate === true } : {}),
    ...(offlineImage ? { offlineImage } : {}),
    ...(banner ? { banner } : {}),
    ...(followers != null && Number.isSafeInteger(followers) && followers >= 0 ? { followers } : {}),
    ...(user?.createdAt ? { joined: string(user.createdAt, 38) } : {}),
  }]
}

/** What Twitch announces about the channel that a raid goes to. */
export type RaidTarget = {
  target_id?: string, target_login?: string, target_display_name?: string, target_profile_image?: string,
  target_stream_name?: string, target_stream_category?: string, target_viewer_count?: string
}
export const raidedChannel = (raid: RaidTarget): Channel | undefined => channel({
  id: raid.target_id, login: raid.target_login, displayName: raid.target_display_name, profileImageURL: raid.target_profile_image,
}, {
  type: 'live', title: raid.target_stream_name, viewersCount: Number(raid.target_viewer_count),
  game: { displayName: raid.target_stream_category, slug: raid.target_stream_category },
})[0]

export type Followed = { currentUser?: { id?: string, followedLiveUsers?: Rows<Broadcaster> | null } | null }
/** Who of the followed channels is live, and whether the list names all of them. */
export const parseFollowed = ({ currentUser }: Followed, viewer: string) => {
  const edges = currentUser?.id === viewer ? currentUser.followedLiveUsers?.edges : undefined
  if (Array.isArray(edges)) return { follows: edges.flatMap(row => channel(row?.node)).filter(row => row.live), whole: edges.length < 100 }
}

const badgeMap = (global: Badge[] = [], channel: Badge[] = []) => {
  const badges = new Map<string, { url: string, title: string }>()
  for (const item of [...global, ...channel]) {
    const url = image(item?.imageURL)
    if (!/^https:\/\/static-cdn\.jtvnw\.net\/badges\/v1\/[a-z0-9-]+\/[124]$/i.test(url)) continue
    if (!item.setID || !item.version) continue
    badges.set(item.setID + '/' + item.version, { url, title: string(item.title) })
  }
  return badges.size ? badges : undefined
}

// Only the public directory can nominate broadcasts for a collaboration lookup.
// A combined audience is a hint, never proof of who is streaming together.
const collaboration = (user?: Broadcaster, video = user?.stream): BroadcastRef[] => {
  const login = string(user?.login).toLowerCase()
  const start = Date.parse(video?.createdAt ?? '')
  const total = video?.collaborationViewersCount
  if (video?.type !== 'live' || total == null || !Number.isSafeInteger(total) || total < 0 ||
    !Number.isFinite(start) || !eligible(video.game) || typeof user?.id !== 'string' || !/^\d{1,20}$/.test(user.id) ||
    !/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') return []
  return [{ login, id: user.id, start }]
}

const liveRecording = (user?: Broadcaster): LiveRecording | undefined => {
  const stream = user?.stream
  const vod = stream?.archiveVideo
  if (!user?.login || !vod || vod.owner?.login !== user.login || !vod.id || !/^\d{1,24}$/.test(vod.id) ||
    vod.status !== 'RECORDING' || vod.broadcastType !== 'ARCHIVE' || vod.restriction !== null ||
    !vod.lengthSeconds || !Number.isSafeInteger(vod.lengthSeconds) || vod.lengthSeconds < 1) return
  const start = Date.parse(vod.createdAt ?? '') / 1000
  const broadcast = Date.parse(stream?.createdAt ?? '') / 1000
  if (!Number.isFinite(start) || !Number.isFinite(broadcast) || Math.abs(start - broadcast) > 120) return
  return { id: vod.id, start, seconds: vod.lengthSeconds }
}

/** Extract display fields only, omitting malformed cards and duplicate channels. */
export const parseCatalog = (data: Directory): Catalog => {
  const users = data.searchUsers?.edges?.flatMap(row => channel(row?.node))
  const onAir = (list?: Rows<Stream> | null) =>
    list?.edges?.flatMap(row => channel(row?.node?.broadcaster, row?.node)).filter(c => c.live)
  const rows = onAir(data.game?.streams ?? data.streams)
  // Twitch puts similar names first. Several games are called Chess, and nearly everyone watches one of them.
  const found = data.searchCategories?.edges?.map(row => row?.node)
    .sort((a, b) => (b?.viewersCount ?? 0) - (a?.viewersCount ?? 0))
  const games = data.game ? category(data.game)
    : (found ?? data.games?.edges?.map(row => row?.node))?.flatMap(item => category(item)) ?? []
  games.push(...[data.art, data.music, data.makers, data.dj].flatMap(category))
  const badges = badgeMap(data.badges, data.user?.broadcastBadges)
  const byLogin = new Map((users ?? rows ?? []).map(c => [c.login, c]))
  const channels = [...byLogin.values()]
  const collaborations = collaboration(data.user)
  const selected = data.user?.stream
  for (const row of data.streams?.edges ?? []) {
    const broadcaster = row?.node?.broadcaster
    if (broadcaster?.login && broadcaster.login !== data.user?.login && byLogin.has(broadcaster.login)) {
      collaborations.push(...collaboration(broadcaster, row.node))
    }
  }
  return {
    channels,
    publicMatches: users ? channels : undefined,
    liveMatches: data.searchStreams || data.tagged ? [...onAir(data.searchStreams) ?? [], ...onAir(data.tagged) ?? []] : undefined,
    related: data.game ? data.games?.edges?.flatMap(row => category(row?.node)) : undefined,
    games: [...new Map(games.map(g => [g.slug, g])).values()],
    // A verified channel keeps its identity when the broadcast isn't eligible for a listing.
    // Discard the listing fields, including its title, image, tags and description.
    profile: data.user ? channel(data.user)[0] ?? channel({
      id: data.user.id, login: data.user.login, displayName: data.user.displayName, roles: data.user.roles,
    })[0] : undefined,
    offline: data.user ? !data.user.stream : undefined,
    watchStream: selected?.type === 'live' ? {
      viewers: count(selected.viewersCount), startedAt: string(selected.createdAt, 38),
      recording: liveRecording(data.user),
    } : undefined,
    coStream: readCoStream(data.user, eligible),
    collaborations: collaborations.length ? collaborations : undefined,
    badges,
    moreStreams: data.game?.streams?.pageInfo?.hasNextPage === true || undefined,
    moreGames: !data.game && data.games?.pageInfo?.hasNextPage === true || undefined,
  }
}

// Twitch's own website sends this public ID for every guest. It names the web app, never a viewer, and
// no cookies or credentials accompany catalog reads. Starting with it saves reading Twitch's page first.
let publicClient: string | undefined = 'kimne78kx3ncx6brgo4mv6wki5h1ko'
let pendingClient: Promise<string> | undefined

// The public configuration arrives well before the end of Twitch's HTML.
// Retain enough overlap for a split identifier, and stop the body as soon
// as the complete quoted value is available.
const clientFromPage = async (response: Response, signal: AbortSignal) => {
  if (!response.body) throw Error('Directory unavailable.')
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder()
  let tail = ''
  let size = 0
  try {
    signal.throwIfAborted()
    while (size < 1024 * 1024) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done || (size += value.byteLength) > 1024 * 1024) break
      const chunk = tail + decoder.decode(value, { stream: true })
      const id = /\bclientId\s*=\s*"([a-z0-9]{30})"/.exec(chunk)?.[1]
      if (id) return id
      tail = chunk.slice(-128)
    }
    throw Error('Directory unavailable.')
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

const loadClient = async (): Promise<string> => {
  const { default: transport } = await import('./platform')
  const url = desktopTwitch('https://www.twitch.tv/')
  const attempt = async (retry: boolean) => {
    const deadline = AbortSignal.timeout(25_000)
    const headers = retry ? { 'X-Tally-Live-Second': String(Math.floor(Date.now() / 1000)) } : undefined
    const response = await responseHead(transport.fetch(url, {
      credentials: 'omit', redirect: 'manual', signal: deadline, ...(headers && { headers }),
    }), deadline)
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      throw Error('Directory unavailable.')
    }
    return clientFromPage(response, deadline)
  }
  try {
    return publicClient = await attempt(false)
  } catch {
    await new Promise(resolve => setTimeout(resolve, 400))
    return publicClient = await attempt(true)
  }
}

const client = (signal: AbortSignal): Promise<string> => {
  if (publicClient) return Promise.resolve(publicClient)
  signal.throwIfAborted()
  if (!pendingClient) {
    const shared = loadClient().finally(() => { pendingClient = undefined })
    shared.catch(() => {})
    pendingClient = shared
  }
  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([pendingClient, aborted]).finally(() => {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  })
}

/** Twitch permits the browser to read its public catalog directly. Only the web page requires FKN. */
export const publicQuery = async <T>(query: string, variables: Record<string, unknown>, cancel: AbortSignal): Promise<T> => {
  const send = async (id: string) => {
    cancel.throwIfAborted()
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(12_000)])
    const response = await fetch('https://gql.twitch.tv/gql', {
      method: 'POST', signal, credentials: 'omit', redirect: 'error',
      headers: { 'Client-ID': id, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ query, variables }),
    })
    if (!response.ok) void response.body?.cancel().catch(() => {})
    return { response, signal }
  }
  const id = await client(cancel)
  let { response, signal } = await send(id)
  if (response.status === 400 || response.status === 401) {
    // Twitch may have replaced the ID. Read the current one from its page and ask once more.
    if (publicClient === id) publicClient = undefined
    const current = await client(cancel)
    if (current !== id) ({ response, signal } = await send(current))
  }
  if (!response.ok) throw Error('Directory unavailable.')
  // CORS can expose the compressed length but hide Content-Encoding. Bound the decoded bytes directly.
  const bytes = await readBytes(new Response(response.body), signal, 1024 * 1024)
  const { data } = JSON.parse(new TextDecoder().decode(bytes))
  if (!data) throw Error('Directory unavailable.')
  return data
}

/** A separate public shelf for Browse. The popular stream list can have no small rooms at all. */
export const smallerRooms = async (languages: string[], signal: AbortSignal) => {
  const filter = languages.length ? ', languages: $languages' : ''
  const query = `query TallySmallRooms${filter ? '($languages: [Language!]!)' : ''} {
    streams(first: 24, options: { sort: VIEWER_COUNT_ASC${filter} }) { ${live} }
  }`
  const data = await publicQuery<Directory>(query, filter ? { languages } : {}, signal)
  if (!Array.isArray(data.streams?.edges)) throw Error('Directory unavailable.')
  return parseCatalog(data).channels
}

/** Public stream listings accept a language enum at the root and strings on a game. */
export const languageCatalog = async (languages: string[], slug: string | undefined, signal: AbortSignal) => {
  const streams = `streams(first: 30, options: { languages: $languages }) { ${live} }`
  const data = slug
    ? await publicQuery<Directory>(`query TallyGameLanguages($slug: String!, $languages: [String!]!) {
        game(slug: $slug) { ${cover} ${streams} }
      }`, { slug, languages }, signal)
    : await publicQuery<Directory>(`query TallyLiveLanguages($languages: [Language!]!) { ${streams} }`, { languages }, signal)
  if (!Array.isArray((slug ? data.game?.streams : data.streams)?.edges)) throw Error('Directory unavailable.')
  return parseCatalog(data)
}

/** Deduplicate expanded Browse categories or Category streams onto an already loaded page. */
export const mergeCatalog = (
  base: Catalog,
  page: { channels?: Channel[], games?: Category[] },
  kind: 'browse' | 'game',
): Catalog => {
  if (kind === 'browse') {
    const games = [...new Map([...base.games, ...page.games ?? []].map(g => [g.slug, g])).values()]
    return { ...base, games, moreGames: false }
  }
  const channels = [...new Map([...base.channels, ...page.channels ?? []].map(c => [c.login, c])).values()]
  return { ...base, channels, moreStreams: false }
}

/** Load up to 100 public categories or category streams without cursor integrity challenges. */
export const expandCatalog = async (
  kind: 'browse' | 'game',
  options: { slug?: string, languages?: string[] },
  signal: AbortSignal,
): Promise<{ channels: Channel[], games: Category[] }> => {
  if (kind === 'browse') {
    const data = await publicQuery<Directory>(
      `query TallyMoreCategories { games(first: 100) { edges { node { ${cover} } } } }`,
      {},
      signal,
    )
    if (!Array.isArray(data.games?.edges)) throw Error('Directory unavailable.')
    return { channels: [], games: parseCatalog(data).games }
  }
  if (!options.slug) throw Error('Directory unavailable.')
  const hasLanguages = !!options.languages?.length
  const query = hasLanguages
    ? `query TallyMoreGameLanguages($slug: String!, $languages: [String!]!) {
        game(slug: $slug) { ${cover} streams(first: 100, options: { languages: $languages }) { ${live} } }
      }`
    : `query TallyMoreCategory($slug: String!) {
        game(slug: $slug) { ${cover} streams(first: 100) { ${live} } }
      }`
  const variables = hasLanguages ? { slug: options.slug, languages: options.languages } : { slug: options.slug }
  const data = await publicQuery<Directory>(query, variables, signal)
  if (!Array.isArray(data.game?.streams?.edges)) throw Error('Directory unavailable.')
  const parsed = parseCatalog(data)
  return { channels: parsed.channels, games: parsed.games }
}

let globalBadges: Badge[] | undefined

/** Twitch lists people without the @. A stream tag has no spaces, but Thai needs its vowel marks and some tags hold a middle dot. */
const searchTerms = (text: string) => {
  const query = text.trim().replace(/^@/, '')
  return { query, tag: query.replace(/[^\p{L}\p{M}\p{N}・]/gu, '') || query }
}

/** Keep a partial category response usable when the public service omits its live shelf. */
export const catalog = async (view: Selection, cancel: AbortSignal): Promise<Catalog> => {
  const variables = view.kind === 'home' ? {} : view.kind === 'channel'
    ? { login: view.login, badges: view.badges, global: view.badges && !globalBadges, rail: view.rail }
    : view.kind === 'game' ? { slug: view.slug } : searchTerms(view.query)
  const data = await publicQuery<Directory>(views[view.kind], variables, cancel)
  if (view.kind === 'channel' && data.user?.login?.toLowerCase() !== view.login) delete data.user
  if (view.kind === 'channel' && view.badges) {
    if (data.badges?.length) globalBadges = data.badges
    else data.badges = globalBadges
  }
  const result = parseCatalog(data)
  if (view.kind === 'home' && !data.streams?.edges) {
    if (!result.games.length) throw Error('Directory unavailable.')
    result.liveUnavailable = true
  }
  if (view.kind === 'game' && !data.game?.streams) throw Error('Directory unavailable.')
  if (view.kind === 'search') {
    const lists = [data.searchUsers, data.searchCategories, data.searchStreams, data.tagged]
    if (!lists.some(list => list?.edges)) throw Error('Directory unavailable.')
    // Twitch can decline one list and answer the others. Show those, and say that something is missing.
    if (!lists.every(list => list?.edges)) result.limited = true
  }
  return result
}

/** A directory search can fail independently of browsing and visiting a public profile.
 * Match public home rows locally. The only possible extra profile is the exact login typed by the viewer.
 */
export const availableSearch = async (query: string, home: Catalog | undefined, signal: AbortSignal): Promise<Catalog> => {
  const text = query.trim().toLowerCase()
  const term = text.replace(/^@/, '')
  const login = /^[a-z0-9_]{1,25}$/.test(term) && targetOf(term)?.kind === 'live' ? term : undefined
  const matches = (value: string) => !!term && value.toLowerCase().includes(term)
  const known = home?.channels.find(row => row.login === login)
  signal.throwIfAborted()
  const [directory, direct] = await Promise.all([
    home ?? catalog({ kind: 'home' }, signal).catch(() => undefined),
    login && !known ? publicQuery<Directory>(views.channel, {
      login, global: false, badges: false, rail: false,
    }, signal).catch(() => undefined) : undefined,
  ])
  signal.throwIfAborted()
  // Use the listing eligibility check, never the watch page's identity-only fallback.
  const exact = known ?? (login && direct?.user?.login?.toLowerCase() === login ? channel(direct.user)[0] : undefined)
  const channels = new Map<string, Channel>()
  if (exact) channels.set(exact.login, exact)
  const peopleOnly = text.startsWith('@')
  for (const row of directory?.channels ?? []) {
    if (channels.has(row.login)) continue
    if (matches(row.login) || matches(row.name) ||
      !peopleOnly && (matches(row.title) || matches(row.game) || row.tags?.some(matches))) channels.set(row.login, row)
  }
  const games = peopleOnly ? [] : directory?.games.filter(game =>
    matches(game.name) || matches(game.slug) || game.tags.some(matches)) ?? []
  return {
    channels: [...channels.values()], games, limited: true,
    publicMatches: [...channels.values()].filter(row => matches(row.login) || matches(row.name)),
  }
}

export const viewsCount = (value?: number) => value != null && Number.isSafeInteger(value) && value >= 0
  ? compactCount(String(value)) + (value === 1 ? ' view' : ' views') : ''

const ownerDetails = (owner?: Broadcaster): Pick<MediaDetails, 'login' | 'name' | 'ownerId' | 'avatar' | 'color' | 'verified' | 'subscribable'> => {
  const login = string(owner?.login).toLowerCase()
  const validLogin = targetOf(login)?.kind === 'live' && /^[a-z0-9_]{1,25}$/.test(login) ? login : undefined
  const tint = string(owner?.primaryColorHex)
  const id = typeof owner?.id === 'string' && /^\d+$/.test(owner.id) ? owner.id : undefined
  return {
    login: validLogin,
    name: string(owner?.displayName, 60) || validLogin,
    ownerId: id,
    avatar: image(owner?.profileImageURL) || undefined,
    color: /^[a-f\d]{6}$/i.test(tint) ? '#' + tint : undefined,
    verified: owner?.roles?.isPartner === true,
    ...(owner?.roles ? { subscribable: owner.roles.isPartner === true || owner.roles.isAffiliate === true } : {}),
  }
}

const storyboardAddress = (value: unknown) => {
  const url = URL.parse(string(value, 512))
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || !/\.json$/i.test(url.pathname)) return
  if (!/^[a-z0-9]+\.cloudfront\.net$|\.(?:ttvnw\.net|jtvnw\.net|twitch\.tv)$/.test(url.hostname)) return
  return url.href
}

/** A published chapter or category transition, measured on the recording timeline. */
export type Chapter = { label: string, time: number, cover?: string }
type ChapterMarker = { description?: string, positionMilliseconds?: number, details?: { game?: Game } }
export type ChapterList = Rows<ChapterMarker>

/** Read the same category transitions in a public shelf and the watch player. */
export const chapterFields = `moments(momentRequestType: VIDEO_CHAPTER_MARKERS) {
  edges { node { description positionMilliseconds details { ... on GameChangeMomentDetails {
    game { displayName slug boxArtURL(width: 54, height: 72) }
  } } } }
}`

/** Keep only distinct, named chapter starts within the playable duration. */
export const chaptersOf = (edges?: ChapterList['edges'], duration?: number) => {
  if (!Array.isArray(edges)) return
  const chapters = new Map<number, Chapter>()
  for (const row of edges.slice(0, 300)) {
    const point = row?.node
    const at = point?.positionMilliseconds
    const game = point?.details?.game
    const label = string(point?.description) || string(game?.displayName)
    if (at == null || !Number.isSafeInteger(at) || at < 0 || (duration && at >= duration * 1000) ||
      !label || !eligible(game) || chapters.has(at)) continue
    const cover = image(game?.boxArtURL)
    chapters.set(at, { label, time: at / 1000, ...(cover && { cover }) })
  }
  if (chapters.size) return [...chapters.values()].sort((a, b) => a.time - b.time)
}

/** Parse public VOD metadata, creator identity, and channel/global badge artwork. */
export const parseVideoDetails = (data: {
  video?: {
    id?: string, title?: string, lengthSeconds?: number, viewCount?: number, publishedAt?: string,
    seekPreviewsURL?: unknown, game?: Game, owner?: Broadcaster,
    previewThumbnailURL?: string, moments?: Rows<ChapterMarker>,
  }
  badges?: Badge[]
}): MediaDetails | undefined => {
  if (data.badges?.length) globalBadges = data.badges
  const video = data.video
  if (!video || !eligible(video.game)) return
  const title = string(video.title, 200)
  return {
    ...ownerDetails(video.owner),
    title: title || undefined,
    game: string(video.game?.displayName) || string(video.game?.name) || undefined,
    gameSlug: string(video.game?.slug) || undefined,
    views: viewsCount(video.viewCount) || undefined,
    date: typeof video.publishedAt === 'string' && Number.isFinite(Date.parse(video.publishedAt)) ? video.publishedAt : undefined,
    duration: typeof video.lengthSeconds === 'number' && Number.isFinite(video.lengthSeconds) && video.lengthSeconds > 0
      ? video.lengthSeconds : undefined,
    storyboardUrl: storyboardAddress(video.seekPreviewsURL),
    thumbnail: image(video.previewThumbnailURL) || undefined,
    chapters: chaptersOf(video.moments?.edges, video.lengthSeconds),
    badges: badgeMap(globalBadges, video.owner?.broadcastBadges),
  }
}

/** Public VOD metadata, creator identity, and channel/global badge artwork. */
export const videoDetails = async (id: string, cancel: AbortSignal): Promise<MediaDetails | undefined> => {
  cancel.throwIfAborted()
  if (!/^\d{1,24}$/.test(id)) return
  const query = `query TallyVideo($id: ID!, $global: Boolean!) {
    video(id: $id) {
      id title lengthSeconds viewCount publishedAt seekPreviewsURL
      previewThumbnailURL(width: 640, height: 360)
      ${chapterFields}
      game { name displayName slug }
      owner { ${profile} id broadcastBadges { ${badgeFields} } }
    }
    badges @include(if: $global) { ${badgeFields} }
  }`
  const data = await publicQuery<Parameters<typeof parseVideoDetails>[0]>(query, { id, global: !globalBadges }, cancel)
  return parseVideoDetails(data)
}

/** Parse public clip metadata including view count, category, broadcaster, and curator. */
export const parseClipDetails = (data: {
  clip?: {
    slug?: string, title?: string, viewCount?: number, createdAt?: string, durationSeconds?: number, thumbnailURL?: string,
    game?: Game, broadcaster?: Broadcaster, curator?: { login?: string, displayName?: string },
  }
}): MediaDetails | undefined => {
  const clip = data.clip
  if (!clip || !eligible(clip.game)) return
  const title = string(clip.title, 200)
  const curator = string(clip.curator?.displayName, 60) || string(clip.curator?.login, 60)
  return {
    ...ownerDetails(clip.broadcaster),
    title: title || undefined,
    game: string(clip.game?.displayName) || string(clip.game?.name) || undefined,
    gameSlug: string(clip.game?.slug) || undefined,
    views: viewsCount(clip.viewCount) || undefined,
    date: typeof clip.createdAt === 'string' && Number.isFinite(Date.parse(clip.createdAt)) ? clip.createdAt : undefined,
    duration: typeof clip.durationSeconds === 'number' && Number.isFinite(clip.durationSeconds) && clip.durationSeconds > 0
      ? clip.durationSeconds : undefined,
    curator: curator || undefined,
    thumbnail: image(clip.thumbnailURL) || undefined,
  }
}

/** Seed the public GQL web client ID already parsed from a Twitch document. */
export const seedPublicClient = (id: string) => {
  if (/^[a-z0-9]{30}$/.test(id)) publicClient = id
}

/** The ID in use, unless Twitch rejected it and its page has not been read yet. */
export const knownClient = () => publicClient

/** Public archive preview fields used to derive a VOD's CloudFront folder without probing. */
export type VideoArchiveInfo = {
  id: string
  broadcastType?: string
  animatedPreviewURL?: string
  seekPreviewsURL?: string
  previewThumbnailURL?: string
}

/** Fetch public archive preview URLs for a VOD ID over the direct GQL endpoint. */
export const videoArchiveInfo = async (
  id: string,
  cancel: AbortSignal,
  clientId?: string,
): Promise<VideoArchiveInfo | undefined> => {
  cancel.throwIfAborted()
  if (!/^\d{1,24}$/.test(id)) return
  if (clientId) seedPublicClient(clientId)
  const query = `query TallyVideoArchive($id: ID!) {
    video(id: $id) {
      id broadcastType animatedPreviewURL seekPreviewsURL previewThumbnailURL(width: 480, height: 270)
    }
  }`
  const data = await publicQuery<{ video?: VideoArchiveInfo | null }>(query, { id }, cancel)
  const video = data.video
  if (!video || typeof video.id !== 'string' || !/^\d{1,24}$/.test(video.id)) return
  return video
}

/** The public recording Twitch is making of a channel's running broadcast. */
export const runningRecording = async (login: string, cancel: AbortSignal) => {
  const data = await publicQuery<Directory>(`query TallyRunningRecording($login: String!) {
    user(login: $login) { login stream { createdAt ${recordingFields} } }
  }`, { login }, cancel)
  return liveRecording(data.user)
}

/** Public live stream ID, start time, and recent archive preview URLs for CloudFront host priority. */
export const liveStreamArchiveSeed = async (
  login: string,
  cancel: AbortSignal,
): Promise<{ streamId?: string, startSeconds?: number, previewUrls: string[] }> => {
  cancel.throwIfAborted()
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') throw Error('Invalid channel.')
  const query = `query TallyLiveArchiveSeed($login: String!) {
    user(login: $login) {
      login
      stream { id createdAt }
      videos(first: 5, type: ARCHIVE, sort: TIME) {
        edges { node { animatedPreviewURL seekPreviewsURL previewThumbnailURL(width: 480, height: 270) } }
      }
    }
  }`
  const data = await publicQuery<{
    user?: {
      login?: string
      stream?: { id?: string, createdAt?: string } | null
      videos?: { edges?: { node?: { animatedPreviewURL?: string, seekPreviewsURL?: string, previewThumbnailURL?: string } | null }[] }
    } | null
  }>(query, { login }, cancel)
  const user = data.user
  if (!user || user.login?.toLowerCase() !== login) return { previewUrls: [] }
  const streamId = typeof user.stream?.id === 'string' && /^\d{1,24}$/.test(user.stream.id) ? user.stream.id : undefined
  const parsed = typeof user.stream?.createdAt === 'string' ? Date.parse(user.stream.createdAt) : NaN
  const startSeconds = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed / 1000) : undefined
  const previewUrls: string[] = []
  for (const edge of user.videos?.edges ?? []) {
    const node = edge?.node
    if (!node) continue
    for (const value of [node.animatedPreviewURL, node.seekPreviewsURL, node.previewThumbnailURL]) {
      if (typeof value === 'string' && value) previewUrls.push(value)
    }
  }
  return { streamId, startSeconds, previewUrls }
}

/** Public clip metadata including view count, category, broadcaster, and curator. */
export const clipDetails = async (slug: string, cancel: AbortSignal): Promise<MediaDetails | undefined> => {
  cancel.throwIfAborted()
  if (!/^[\w-]{1,128}$/.test(slug)) return
  const query = `query TallyClip($slug: ID!) {
    clip(slug: $slug) {
      slug title viewCount createdAt durationSeconds thumbnailURL(width: 640, height: 360)
      game { name displayName slug }
      broadcaster { ${profile} id }
      curator { login displayName }
    }
  }`
  const data = await publicQuery<Parameters<typeof parseClipDetails>[0]>(query, { slug }, cancel)
  return parseClipDetails(data)
}
