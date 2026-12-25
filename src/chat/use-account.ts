import { useCallback, useLayoutEffect, useMemo, useRef } from 'preact/hooks'
import { accountRequests, type AccountRequests } from '../account-requests'
import type { Session } from '../auth'
import { followedLive, oldAfter, type AccountRail } from '../following'
import { chatAccount, ChatError, readChat, type ChatSnapshot, type ChatViewer, type SaveChat } from './account'

/** When Twitch was last asked who is live. Every channel opens a page of its own, and all share this clock. */
const asked = new WeakMap<Session, number>()

/** Bind all reads and writes to one channel, account and anonymous-mode choice. */
export const useChatAccount = (session: Session | undefined, login: string, room: string, snapshot: ChatSnapshot | undefined, save: SaveChat,
  onFollowed?: (rail: AccountRail) => void) => {
  const followed = useRef(onFollowed)
  followed.current = onFollowed
  const current = useRef<ChatViewer | undefined>(undefined)
  const data = session && snapshot?.login === login ? snapshot : undefined
  const mismatch = !!(data && room && data.viewer.channelID !== room)
  const viewer = current.current = mismatch ? undefined : data?.viewer
  const connection = useMemo(() => {
    if (!session) return
    const cancel = new AbortController()
    const request = accountRequests(session, cancel.signal)
    // Twitch's page is open for the request, so it can also say who is live by now.
    const run: AccountRequests = async task => {
      const result = await request(task)
      const viewer = current.current?.id
      if (viewer && followed.current && Date.now() - (asked.get(session) ?? 0) > oldAfter) {
        asked.set(session, Date.now())
        void request((frame, signal) => followedLive(frame, signal, viewer)).then(rail => followed.current?.(rail), () => {})
      }
      return result
    }
    const account = chatAccount(run, login, () => current.current, fresh => {
      if (cancel.signal.aborted) return
      const { mod, vip, warning, rules } = fresh
      save(old => old.viewer.id === fresh.id && old.viewer.channelID === fresh.channelID
        ? { ...old, viewer: { ...old.viewer, mod, vip, warning, rules } } : old)
    })
    return { account, cancel, load: () => run((frame, signal) => readChat(frame, signal, login, session)) }
  }, [session, login, save])
  useLayoutEffect(() => {
    return () => connection?.cancel.abort()
  }, [connection])
  const ensure = useCallback(async (reload = false) => {
    if (!connection || mismatch) throw new ChatError('Chat account unavailable.')
    if (current.current && !reload) return current.current
    const next = await connection.load()
    connection.cancel.signal.throwIfAborted()
    if ((room && room !== next.viewer.channelID) || (current.current && current.current.id !== next.viewer.id)) {
      throw new ChatError('Chat account changed.')
    }
    current.current = next.viewer
    save(next)
    return next.viewer
  }, [connection, mismatch, save, room])
  const update = useCallback((patch: Partial<Pick<ChatViewer, 'bits' | 'points' | 'color' | 'warning'>>) => {
    if (connection?.cancel.signal.aborted) return
    save(old => ({ ...old, viewer: { ...old.viewer, ...patch } }))
  }, [save, connection])
  return { account: connection?.account, viewer, recent: viewer && data?.recent, ensure, update }
}
