import { knownClient, runningRecording, seedPublicClient } from '../catalog'
import type { ArchiveLocation } from './cdn-archive'
import type { MediaFetch } from './request'
import type { Source } from './source'
import type { Target } from '../routes'
import origins from '../origins.json'
import { MediaError, readBytes, responseHead } from './request'

const endpoint = 'https://gql.twitch.tv/gql'

/** Only a missing master at this address means the selected channel is offline. */
export const liveRoot = 'https://usher.ttvnw.net/api/channel/hls/'
/** VOD HLS can use the specific recording distribution as well as Twitch delivery hosts. */
export const recordingRoot = 'https://usher.ttvnw.net/vod/'

/** Only an explicit refusal can request a recording check or CloudFront archive fallback. */
export class RecordingRestricted extends Error {
  readonly archiveHint?: ArchiveLocation
  readonly clientId?: string
  constructor(message = 'Playback unavailable.', details?: { archiveHint?: ArchiveLocation, clientId?: string }) {
    super(message)
    this.archiveHint = details?.archiveHint
    this.clientId = details?.clientId
  }
}

/** Twitch answered and said no. Asking again in other words would not change that. */
export class PlaybackRefused extends Error {}

/** Twitch names no grant for what does not exist, or not any more. */
export class PlaybackMissing extends PlaybackRefused {}

/** Give time-sensitive reads the same FKN cache key within one second. */
export const currentRead = (init: RequestInit) => {
  const headers = new Headers(init.headers)
  headers.set('X-Tally-Live-Second', String(Math.floor(Date.now() / 1000)))
  return { ...init, headers }
}

/** Refresh the live window, keeping the same keys for media segments. */
export const liveRequest = (send: MediaFetch): MediaFetch => (address, init) => {
  if (address !== endpoint && !new URL(address).pathname.endsWith('.m3u8')) return send(address, init)
  return send(address, currentRead(init))
}

// The watch document publishes the public web player's request alongside its initial data.
// Treat it as inert text. No page code, account headers or session data run in Tally.
const playbackRequest = (markup: string) => {
  for (const [, script] of markup.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (!script?.includes(endpoint) || !script.includes('streamPlaybackAccessToken(')) continue
    const client = /\bclientId\s*=\s*"([a-z0-9]{30})"/.exec(script)?.[1]
    const query = /\bquery\s*=\s*'(query PlaybackAccessToken_Template\([^']{1,2048})'/.exec(script)?.[1]
    if (client && query && query.includes('streamPlaybackAccessToken(')) return { client, query }
  }
}

// Ask for an explicit access decision on live channels, recordings and clips.
const live = `query PlaybackAccessToken_Template($login: String!, $playerType: String!, $platform: String!) {
  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) {
    authorization { isForbidden } signature value
  }
}`
const recording = `query PlaybackAccessToken_Template($vodID: ID!, $playerType: String!, $platform: String!) {
  videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) {
    authorization { isForbidden } signature value
  }
}`
const clip = `query VideoAccessToken_Clip($slug: ID!) {
  clip(slug: $slug) {
    playbackAccessToken(params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) {
      authorization { isForbidden } signature value
    }
    videoQualities { quality sourceURL }
  }
}`

/** A validated direct clip rendition authorized by Twitch's playback grant. */
export type ClipQuality = { label: string, height: number, url: string }

/** Filter clip renditions to approved HTTPS MP4 hosts sorted highest quality first. */
export const clipQualities = (qualities: unknown): ClipQuality[] => {
  const byHeight = new Map<number, ClipQuality>()
  for (const row of Array.isArray(qualities) ? qualities : []) {
    const url = typeof row?.sourceURL === 'string' && URL.parse(row.sourceURL)
    const size = Number(row?.quality)
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || !url.pathname.endsWith('.mp4')) continue
    if (!origins['Clip playback'].includes(url.hostname) && !origins['Thumbnails, clips and Twitch emotes'].includes(url.hostname)) continue
    if (!Number.isFinite(size) || size <= 0) continue
    if (!byHeight.has(size)) byHeight.set(size, { label: size + 'p', height: size, url: url.href })
  }
  return [...byHeight.values()].sort((a, b) => b.height - a.height)
}

/** Resolve one public selection. A missing or declined grant stops before any media request. */
export const twitchSource = async (
  target: Target, markup: string, send: MediaFetch, signal: AbortSignal,
  playerType: 'site' | 'animated_thumbnails' = 'site',
): Promise<Source | undefined> => {
  const request = playbackRequest(markup)
  if (!request) return
  // A template that ignores the thumbnail player type could silently request the watch stream.
  if (playerType === 'animated_thumbnails' &&
    (target.kind !== 'live' || !/\bstreamPlaybackAccessToken\([^)]*\bplayerType\s*:\s*\$playerType\b/.test(request.query))) return
  seedPublicClient(request.client)
  if (!valid(target)) return
  return resolvePlayback(target, request, send, signal, playerType)
}

const valid = ({ kind, id }: Target) =>
  (kind === 'live' ? /^[a-z0-9_]{1,25}$/ : kind === 'video' ? /^\d{1,24}$/ : /^[\w-]{1,128}$/).test(id)

/** Ask with the request Twitch's page is known to make, without downloading that page first. */
export const directSource = async (
  target: Target, send: MediaFetch, signal: AbortSignal, playerType: 'site' | 'animated_thumbnails' = 'site',
): Promise<Source | undefined> => {
  const client = knownClient()
  if (client && valid(target)) return resolvePlayback(target, { client, query: live }, send, signal, playerType)
}

const resolvePlayback = async (
  target: Target, request: { client: string, query: string }, send: MediaFetch, signal: AbortSignal,
  playerType: 'site' | 'picture-by-picture' | 'animated_thumbnails',
): Promise<Source> => {
  const { kind, id } = target
  const variables = kind === 'clip' ? { slug: id } : {
    login: kind === 'live' ? id : '', isLive: kind === 'live', isVod: kind === 'video',
    vodID: kind === 'video' ? id : '', playerType, platform: 'web',
  }
  signal.throwIfAborted()
  const response = await responseHead(liveRequest(send)(endpoint, {
    method: 'POST', signal, credentials: 'omit', redirect: 'manual',
    headers: { 'Client-ID': request.client, 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({
      operationName: kind === 'clip' ? 'VideoAccessToken_Clip' : 'PlaybackAccessToken_Template',
      query: kind === 'clip' ? clip : kind === 'video' ? recording : request.query,
      variables,
    }),
  }), signal)
  if (response.status !== 200 || (response.url && response.url !== endpoint)) {
    void response.body?.cancel().catch(() => {})
    if (response.url && response.url !== endpoint) throw Error('Unexpected playback location.')
    throw new MediaError(response)
  }
  const bytes = await readBytes(response, signal, 64 * 1024)
  const reply = JSON.parse(new TextDecoder().decode(bytes))
  const data = reply?.data
  const playback = kind === 'clip' ? data?.clip && data.clip.playbackAccessToken
    : kind === 'video' ? data?.videoPlaybackAccessToken : data?.streamPlaybackAccessToken
  if (!reply?.errors?.length && kind === 'video' && playback?.authorization?.isForbidden === true) {
    throw new RecordingRestricted('Playback unavailable.', { clientId: request.client })
  }
  if (!reply?.errors?.length && playback?.authorization?.isForbidden === true) throw new PlaybackRefused('Playback unavailable.')
  if (!reply?.errors?.length && playback === null) throw new PlaybackMissing('Playback unavailable.')
  if (reply?.errors?.length || playback?.authorization?.isForbidden !== false) throw Error('Playback unavailable.')
  const { value, signature } = playback
  if (typeof value !== 'string' || !value || typeof signature !== 'string' || !signature) throw Error('Incomplete playback data.')

  if (kind === 'clip') {
    const authorized = clipQualities(data.clip.videoQualities).map(item => {
      const signed = new URL(item.url)
      signed.searchParams.set('token', value)
      signed.searchParams.set('sig', signature)
      return { ...item, url: signed.href }
    })
    const best = authorized[0]
    if (!best) throw Error('No available clip.')
    return { type: 'mp4', url: best.url, qualities: authorized }
  }
  const url = new URL((kind === 'live' ? liveRoot : recordingRoot) + id + '.m3u8')
  if (playerType === 'site') {
    url.searchParams.set('allow_source', 'true')
    if (kind === 'live') url.searchParams.set('allow_audio_only', 'true')
  }
  url.searchParams.set(kind === 'live' ? 'token' : 'nauth', value)
  url.searchParams.set(kind === 'live' ? 'sig' : 'nauthsig', signature)
  const source: Source = { type: 'hls', url: url.href }
  if (kind === 'live' && playerType === 'site') {
    // Each picture during a break needs its own decision. Do not retain the original document or lookup deadline.
    source.preview = async (stop, recorded) => {
      if (!recorded) return resolvePlayback({ kind, id }, request, send, stop, 'picture-by-picture')
      const recording = await runningRecording(id, stop)
      if (!recording) throw Error('No public recording.')
      return resolvePlayback({ kind: 'video', id: recording.id, seconds: 0 }, request, send, stop, 'site')
    }
  }
  return source
}
