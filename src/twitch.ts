import type { Session } from './auth'

import origins from './origins.json'

/** A live broadcast. Its id matches the stream_id on its eventual archive. */
export type Stream = {
  id: string
  userId: string
  login: string
  name: string
  title: string
  game: string
  thumbnail: string
  startedAt: string
  viewers: number
}

/** A channel in search or on a watch page, including offline channels. */
export type Channel = {
  id: string
  login: string
  name: string
  title: string
  game: string
  thumbnail: string
  live: boolean
}

/** A published archive. Twitch reports duration in hours, minutes and seconds. */
export type Video = {
  id: string
  title: string
  thumbnail: string
  duration: string
  createdAt: string
  streamId: string
}

/** A clip's duration is in seconds and can include a fractional part. */
export type Clip = {
  id: string
  broadcasterId: string
  title: string
  thumbnail: string
  duration: number
}

type Row = Record<string, unknown>

const read = async ({ token, clientId }: Session, path: string, params: Record<string, string>, signal?: AbortSignal): Promise<Row[]> => {
  const url = new URL('https://api.twitch.tv/helix/' + path)
  url.search = new URLSearchParams(params).toString()
  const timeout = AbortSignal.timeout(15_000)
  const response = await fetch(url, {
    headers: { 'Client-Id': clientId, Authorization: `Bearer ${token}` },
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!response.ok) throw Object.assign(new Error('Twitch request failed.'), { status: response.status })
  const body = await response.json()
  if (!Array.isArray(body?.data)) throw new Error('Invalid Twitch response.')
  return body.data.filter((row: unknown) => row && typeof row === 'object')
}

const text = (value: unknown) => typeof value === 'string' ? value : ''
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0

/** Origins shared by the thumbnail allowlist and the app's direct-host inventory. */
export const mediaHosts = origins['Thumbnails, clips and Twitch emotes']
const clipHosts = mediaHosts.filter(host => host.startsWith('clips-media-assets') || host.endsWith('.clips.twitchcdn.net'))

const asset = (value: unknown, hosts: string[]) => {
  const url = URL.parse(text(value))
  if (url?.protocol === 'https:' && hosts.includes(url.host) && !url.username && !url.password) return url.href
}

const thumbnail = (value: unknown) => asset(text(value)
  .replace(/%?\{width\}/g, '320')
  .replace(/%?\{height\}/g, '180'), mediaHosts) ?? ''

const toStream = (row: Row): Stream => ({
  id: text(row.id),
  userId: text(row.user_id),
  login: text(row.user_login),
  name: text(row.user_name),
  title: text(row.title),
  game: text(row.game_name),
  thumbnail: thumbnail(row.thumbnail_url),
  startedAt: text(row.started_at),
  viewers: number(row.viewer_count),
})

/** The current live directory, in Twitch's viewer order. */
export const streams = async (session: Session, signal?: AbortSignal) =>
  (await read(session, 'streams', {}, signal)).map(toStream)

/** Live channels followed by this viewer. */
export const followed = async (session: Session, signal?: AbortSignal) =>
  (await read(session, 'streams/followed', { user_id: session.userId }, signal)).map(toStream)

/** Search by channel name, preserving Twitch's ordering of live and offline matches. */
export const search = async (session: Session, query: string, signal?: AbortSignal): Promise<Channel[]> => {
  if (!query.trim()) return []
  const results = await read(session, 'search/channels', { query: query.trim() }, signal)
  return results.map(row => ({
    id: text(row.id),
    login: text(row.broadcaster_login),
    name: text(row.display_name),
    title: text(row.title),
    game: text(row.game_name),
    thumbnail: thumbnail(row.thumbnail_url),
    live: row.is_live === true,
  }))
}

/** Resolve a Twitch login to a channel and its live broadcast, if any. */
export const channel = async (session: Session, login: string, signal?: AbortSignal): Promise<{ channel: Channel, stream?: Stream } | undefined> => {
  const [user] = await read(session, 'users', { login }, signal)
  const id = text(user?.id)
  if (!user || !id) return
  const [live] = await read(session, 'streams', { user_id: id }, signal)
  const [info] = live ? [live] : await read(session, 'channels', { broadcaster_id: id }, signal)
  return {
    channel: {
      id,
      login: text(user.login),
      name: text(user.display_name),
      title: text(info?.title),
      game: text(info?.game_name),
      thumbnail: thumbnail(user.profile_image_url),
      live: !!live,
    },
    stream: live ? toStream(live) : undefined,
  }
}

/** Newest public archive metadata. Playback permissions stay with Twitch. */
export const videos = async (session: Session, userId: string, signal?: AbortSignal): Promise<Video[]> => {
  const results = await read(session, 'videos', { user_id: userId, type: 'archive' }, signal)
  return results.map(row => ({
    id: text(row.id),
    title: text(row.title),
    thumbnail: thumbnail(row.thumbnail_url),
    duration: text(row.duration),
    createdAt: text(row.created_at),
    streamId: text(row.stream_id),
  }))
}

/** An earlier broadcast by the same streamer must never be offered as live rewind. */
export const liveArchive = (stream: Stream, archives: Video[]) =>
  archives.find(video => !!stream.id && video.streamId === stream.id)

const toClip = (row: Row): Clip => ({
  id: text(row.id),
  broadcasterId: text(row.broadcaster_id),
  title: text(row.title),
  thumbnail: thumbnail(row.thumbnail_url),
  duration: number(row.duration),
})

/** Top clips for a channel, in Twitch's view-count order. */
export const clips = async (session: Session, userId: string, signal?: AbortSignal) =>
  (await read(session, 'clips', { broadcaster_id: userId }, signal)).map(toClip)

/** Resolve a pasted clip slug to its broadcaster and metadata. */
export const clip = async (session: Session, id: string, signal?: AbortSignal) => {
  const [row] = await read(session, 'clips', { id }, signal)
  return row && toClip(row)
}

/** Get a temporary download URL for a broadcaster or editor. Twitch omits unavailable clips. */
export const downloadClip = async (session: Session, item: Clip, signal?: AbortSignal) => {
  const scope = session.userId === item.broadcasterId ? 'channel:manage:clips' : 'editor:manage:clips'
  if (!session.scopes.includes(scope)) return
  const results = await read(session, 'clips/downloads', {
    editor_id: session.userId,
    broadcaster_id: item.broadcasterId,
    clip_id: item.id,
  }, signal)
  const match = results.find(row => row.clip_id === item.id)
  return asset(match?.landscape_download_url, clipHosts) ?? asset(match?.portrait_download_url, clipHosts)
}
