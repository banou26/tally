import { bounded, type Session } from '../auth'
import { accountRequests, liveDecision } from '../account-requests'
import { delay } from '../delay'
import { targetOf } from '../routes'

type Choice = { master: string, signal: AbortSignal }

/** One live selection per mounted player. The account check and the public
 * master can finish in either order, including after a player retry. */
export class ViewerPlayback extends EventTarget {
  current?: Choice
  private checking?: 'pending' | 'subscribed'
  private deadline?: AbortSignal

  get pending() {
    return this.checking === 'subscribed' || (this.checking === 'pending' && !this.deadline?.aborted)
  }

  update(choice: Choice | 'pending' | 'subscribed' | undefined) {
    this.current = typeof choice === 'object' ? choice : undefined
    this.checking = typeof choice === 'string' ? choice : undefined
    if (!this.checking) {
      this.deadline = undefined
      this.dispatchEvent(new Event('change'))
    }
  }

  /** Only an unknown benefit uses the short grace period. Once subscribed,
   * wait for the bounded account request or cancellation of this HLS read. */
  async wait(signal: AbortSignal) {
    while (this.pending) {
      signal.throwIfAborted()
      const stop = new AbortController()
      const signals = [signal, stop.signal]
      if (this.checking === 'pending') signals.push(this.deadline ??= AbortSignal.timeout(4500))
      const until = AbortSignal.any(signals)
      await new Promise<void>(resolve => {
        const done = () => resolve()
        this.addEventListener('change', done, { signal: until })
        until.addEventListener('abort', done, { once: true })
      })
      stop.abort()
    }
    signal.throwIfAborted()
  }
}

/** An existing subscription permits a lookup. Twitch still decides whether to supply live video. */
export const subscriberPlaylist = (session: Session, channel: string, cancel: AbortSignal) => bounded(cancel, 45_000, async active => {
  if (!/^[a-z0-9_]{1,25}$/.test(channel) || targetOf(channel)?.kind !== 'live') return
  const closed = new AbortController()
  const read = accountRequests(session, AbortSignal.any([active, closed.signal]), 'live')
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
})
