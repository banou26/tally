import type { Session } from '../auth'
import { accountRequests, liveDecision } from '../account-requests'
import { delay } from '../delay'
import { targetOf } from '../routes'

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

/** An existing subscription permits a lookup. Twitch still decides whether to supply live video. */
export const subscriberPlaylist = async (session: Session, channel: string, cancel: AbortSignal) => {
  if (!/^[a-z0-9_]{1,25}$/.test(channel) || targetOf(channel)?.kind !== 'live') return
  const closed = new AbortController()
  const read = accountRequests(session, AbortSignal.any([cancel, closed.signal]), 'live')
  try {
    return await read(async (frame, signal) => {
      let master = await liveDecision(frame, channel)
      if (master === null) {
        await delay(400, signal)
        master = await liveDecision(frame, channel)
      }
      signal.throwIfAborted()
      if (typeof master === 'string' && master.startsWith('#EXTM3U\n#EXT-X-STREAM-INF:') && master.length <= 131072) return master
    })
  } finally {
    closed.abort()
  }
}
