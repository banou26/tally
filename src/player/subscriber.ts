import { directoryFrame, frameTask, type Session } from '../auth'
import { delay } from '../delay'
import { desktopTwitch, targetOf } from '../routes'

type Choice = { master: string, signal: AbortSignal }

/** One live selection per mounted player. The account check and the public
 * master can finish in either order, including after a player retry. */
export class ViewerPlayback extends EventTarget {
  current?: Choice
  private checking = false
  private deadline?: AbortSignal

  get pending() {
    return this.checking && !this.deadline?.aborted
  }

  update(choice: Choice | 'pending' | undefined) {
    this.current = choice === 'pending' ? undefined : choice
    this.checking = choice === 'pending'
    if (!this.checking) {
      this.deadline = undefined
      this.dispatchEvent(new Event('change'))
    }
  }

  /** Refreshes and quality switches share one wait budget from the first break.
   * An eventual decision is still useful after this deadline. */
  async wait(signal: AbortSignal) {
    if (!this.pending) return
    signal.throwIfAborted()
    const stop = new AbortController()
    this.deadline ??= AbortSignal.timeout(4500)
    const until = AbortSignal.any([signal, stop.signal, this.deadline])
    await new Promise<void>(resolve => {
      const done = () => resolve()
      this.addEventListener('change', done, { signal: until })
      until.addEventListener('abort', done, { once: true })
    })
    stop.abort()
    signal.throwIfAborted()
  }
}

type Bootstrap = {
  contentType: string
  playerType: string
  platform: string
  request: Promise<Response>
}

/**
 * Runs entirely in the attached Twitch document, without a closure. Use the live
 * decision Twitch already requested. Only rendition lines leave this document.
 * Null permits one more attempt for a missing, spent or interrupted response.
 * A refusal or a different viewer/channel is terminal for this attempt.
 */
export const viewerMaster = async (channel: string) => {
  if (location.origin !== 'https://www.twitch.tv' || location.pathname.toLowerCase() !== '/' + channel) return
  const page = window as Window & { __vat?: Bootstrap }
  for (let i = 0; !page.__vat && i < 40; i++) await new Promise(resolve => setTimeout(resolve, 50))
  const player = page.__vat
  if (!player) return null
  if (player.contentType !== 'live' || player.playerType !== 'site' || player.platform !== 'web') return
  const interrupted = (error: unknown) => {
    if (error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError') return null
    throw error
  }
  const unavailable = (response: Response) =>
    !response.headers.has('Retry-After') && [408, 500, 502, 503, 504].includes(response.status) ? null : undefined
  const response = await Promise.resolve(player.request).catch(interrupted)
  if (response === null) return null
  if (response?.url !== 'https://gql.twitch.tv/gql') return
  if (!response.ok) return unavailable(response)
  if (response.bodyUsed) return null
  const reply = await response.clone().json().catch(interrupted)
  if (reply === null) return null
  const grant = reply?.data?.streamPlaybackAccessToken
  if (reply?.errors?.length || grant?.authorization?.isForbidden !== false ||
    typeof grant.signature !== 'string' || !grant.signature || typeof grant.value !== 'string') return
  const live = JSON.parse(grant.value)
  if (live?.channel !== channel || !(Number(live.user_id) > 0) || location.pathname.toLowerCase() !== '/' + channel) return
  const master = new URL('https://usher.ttvnw.net/api/channel/hls/' + channel + '.m3u8')
  master.search = new URLSearchParams({
    allow_source: 'true', allow_audio_only: 'true', token: grant.value, sig: grant.signature,
  }).toString()
  const result = await fetch(master, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000) }).catch(interrupted)
  if (!result) return null
  if (!result.ok) {
    void result.body?.cancel().catch(() => {})
    return unavailable(result)
  }
  const playlist = await result.text().catch(interrupted)
  if (playlist === null) return null
  if (playlist.length > 128 * 1024 || !playlist.startsWith('#EXTM3U')) return
  const lines = playlist.split(/\r?\n/)
  const variants = ['#EXTM3U']
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.startsWith('#EXT-X-STREAM-INF:') && lines[i + 1]?.startsWith('https://')) {
      variants.push(lines[i]!, lines[i + 1]!)
    }
  }
  return variants.length > 1 ? variants.join('\n') + '\n' : undefined
}

/** An existing subscription permits a lookup. Twitch still decides whether to supply live video. */
export const subscriberPlaylist = async (session: Session, channel: string, cancel: AbortSignal) => {
  if (!/^[a-z0-9_]{1,25}$/.test(channel) || targetOf(channel)?.kind !== 'live') return
  const closed = new AbortController()
  const signal = AbortSignal.any([cancel, session.signal, closed.signal, AbortSignal.timeout(45_000)])
  signal.throwIfAborted()
  const iframe = directoryFrame('Subscriber playback')
  try {
    return await frameTask(signal, async () => {
      const frame = await session.attach(iframe, () => closed.abort())
      signal.throwIfAborted()
      const [permission] = await frame.requestPermissions([{
        category: 'evaluation', reason: 'Use your Twitch subscription for live playback on this channel',
      }])
      if (!permission?.allow || signal.aborted) return
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt) await delay(400, signal)
        await frame.goto(desktopTwitch('https://www.twitch.tv/' + channel), { waitUntil: 'commit', timeout: 10_000 })
        signal.throwIfAborted()
        const master = await frame.evaluate(viewerMaster, channel)
        if (master !== null) return master
      }
    })
  } finally {
    closed.abort()
    iframe.remove()
  }
}
