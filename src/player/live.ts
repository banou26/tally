import type { MediaFetch } from './request'
import type { Source } from './source'
import { readBytes, responseHead } from './request'

const endpoint = 'https://gql.twitch.tv/gql'

/** Only a missing master at this address means the selected channel is offline. */
export const liveRoot = 'https://usher.ttvnw.net/api/channel/hls/'

/** FKN can reuse identical reads. Refresh the live window, keeping the same keys for media segments. */
export const liveRequest = (send: MediaFetch): MediaFetch => (address, init) => {
  if (address !== endpoint && !new URL(address).pathname.endsWith('.m3u8')) return send(address, init)
  const headers = new Headers(init.headers)
  headers.set('X-Tally-Live-Second', String(Math.floor(Date.now() / 1000)))
  return send(address, { ...init, headers })
}

// The channel document publishes the public web player's request alongside its initial data.
// Treat it as inert text. No page code, account headers or session data run in Tally.
const playbackRequest = (markup: string) => {
  for (const [, script] of markup.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (!script?.includes(endpoint) || !script.includes('streamPlaybackAccessToken(')) continue
    const client = /\bclientId\s*=\s*"([a-z0-9]{30})"/.exec(script)?.[1]
    const query = /\bquery\s*=\s*'(query PlaybackAccessToken_Template\([^']{1,2048})'/.exec(script)?.[1]
    if (client && query && query.includes('streamPlaybackAccessToken(')) return { client, query }
  }
}

/** Resolve only the selected public channel. An absent or declined grant must never reach HLS. */
export const liveSource = async (
  login: string, markup: string, send: MediaFetch, signal: AbortSignal,
): Promise<Source | undefined> => {
  const request = playbackRequest(markup)
  if (!request || !/^[a-z0-9_]{1,25}$/.test(login)) return
  signal.throwIfAborted()
  const response = await responseHead(liveRequest(send)(endpoint, {
    method: 'POST', signal, credentials: 'omit', redirect: 'manual',
    headers: { 'Client-ID': request.client, 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({
      operationName: 'PlaybackAccessToken_Template', query: request.query,
      variables: { login, isLive: true, isVod: false, vodID: '', playerType: 'site', platform: 'web' },
    }),
  }), signal)
  if (response.status !== 200 || (response.url && response.url !== endpoint)) {
    void response.body?.cancel().catch(() => {})
    throw Error('Live playback request failed.')
  }
  const bytes = await readBytes(response, signal, 64 * 1024)
  const reply = JSON.parse(new TextDecoder().decode(bytes))
  const playback = reply?.data?.streamPlaybackAccessToken
  if (reply?.errors?.length || playback?.authorization?.isForbidden !== false) throw Error('Live playback unavailable.')
  const { value, signature } = playback
  if (typeof value !== 'string' || !value || typeof signature !== 'string' || !signature) throw Error('Incomplete playback data.')

  const url = new URL(liveRoot + login + '.m3u8')
  url.search = new URLSearchParams({
    allow_source: 'true', allow_audio_only: 'true', token: value, sig: signature,
  }).toString()
  return { type: 'hls', url: url.href }
}
