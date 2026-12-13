import { avatar } from './card-fields'
import { targetOf } from './routes'

const identity = 'login displayName profileImageURL(width: 50)'
const broadcast = 'type viewersCount createdAt isMature title game { slug }'

/** Select this only on the current broadcast, alongside the existing channel fields. */
export const coStreamFields = `costreamDetails {
  role costreamersCount totalViewersCount
  organizer { ${identity} stream { ${broadcast} costreamDetails { role totalViewersCount } } }
  topCostreamers { ${identity} stream { ${broadcast} } }
}`

type Broadcaster = {
  login?: string, displayName?: string, profileImageURL?: string
  stream?: {
    type?: string, viewersCount?: number, isMature?: boolean, title?: string, game?: { slug?: string }
    createdAt?: string, costreamDetails?: unknown
  } | null
}
type Details = {
  role?: string, costreamersCount?: number, totalViewersCount?: number
  organizer?: Broadcaster, topCostreamers?: Broadcaster[]
}
type Member = { login: string, name: string, avatar?: string, viewers: number, link: boolean }
export type CoStream = {
  login: string, start: number, expires: number, showTitle: boolean
  total: number, count: number, main: Member, guests: Member[]
}

const count = (value?: number): value is number => value != null && Number.isSafeInteger(value) && value >= 0
const loginOf = (value?: string) => typeof value === 'string' && /^[a-z0-9_]{1,25}$/i.test(value) &&
  targetOf(value)?.kind === 'live' ? value.toLowerCase() : undefined
const startOf = (value?: string) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value)
  ? Date.parse(value) : NaN
const unrestricted = (stream: NonNullable<Broadcaster['stream']>) =>
  stream.isMature === false && typeof stream.title === 'string' && !/\b18\s*\+/.test(stream.title)

/** Never infer membership from shared chat or sum individual audiences. */
export const readCoStream = (user: Broadcaster | undefined, eligible: (game?: { slug?: string }) => boolean): CoStream | undefined => {
  const stream = user?.stream
  const data = stream?.costreamDetails as Details | undefined
  if (stream?.type !== 'live' || !data || !eligible(stream.game) || !count(data.costreamersCount) ||
    !data.costreamersCount || !Array.isArray(data.topCostreamers)) return

  const login = loginOf(user?.login)
  const start = startOf(stream.createdAt)
  if (!login || !Number.isFinite(start)) return
  const showTitle = unrestricted(stream)
  const member = (row?: Broadcaster): Member | undefined => {
    const id = loginOf(row?.login)
    const video = row?.stream
    if (!id || video?.type !== 'live' || !count(video.viewersCount) || !eligible(video.game)) return
    const name = typeof row?.displayName === 'string' ? row.displayName.trim().slice(0, 60) : ''
    const link = unrestricted(video) && (id !== login || showTitle)
    const image = link && typeof row?.profileImageURL === 'string' ? avatar(row.profileImageURL) : undefined
    return { login: id, name: name || id, avatar: image, viewers: video.viewersCount, link }
  }
  const main = member(data.organizer)
  if (!main || (data.role !== 'ORGANIZER' && data.role !== 'COSTREAMER')) return
  const organizer = data.role === 'ORGANIZER'
  if (organizer !== (login === main.login)) return

  // On a co-streamer's page the top-level total is their own count. Read the organizer's total instead.
  const host = data.organizer?.stream
  if (organizer && start !== startOf(host?.createdAt)) return
  const audience = organizer ? data : host?.costreamDetails as Details | undefined
  const total = audience?.totalViewersCount
  if (audience?.role !== 'ORGANIZER' || !count(total) || total < main.viewers) return

  const rows = new Map<string, Member>()
  for (const row of data.topCostreamers) {
    const guest = member(row)
    if (guest?.login === login && start !== startOf(row.stream?.createdAt)) return
    if (guest && guest.login !== main.login && guest.viewers <= total) rows.set(guest.login, guest)
  }
  if (!rows.size || rows.size > data.costreamersCount ||
    (!organizer && rows.size === data.costreamersCount && !rows.has(login))) return
  // useChannel polls every 90s. Allow one request timeout, then drop an unconfirmed status.
  return { login, start, expires: Date.now() + 105_000, showTitle,
    total, count: data.costreamersCount, main, guests: [...rows.values()].slice(0, 5) }
}
