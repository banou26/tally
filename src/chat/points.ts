import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { accessPaused, retryAccess, type Session } from '../auth'
import { ChatError, declined, type ChatAccount, type ChatViewer } from './account'

const claim = `mutation TallyClaimBonus($input: ClaimCommunityPointsInput!) {
  claimCommunityPoints(input: $input) { claim { id pointsEarnedTotal } currentPoints error { code } }
}`
const bonusQuery = `query TallyBonus($channelID: ID!) {
  currentUser { id }
  user(id: $channelID) {
    id channel { id self { communityPoints { availableClaim { id } } } communityPointsSettings { isEnabled } }
  }
}`

type Data = {
  user?: {
    id: string
    channel?: {
      id: string
      self?: { communityPoints?: { availableClaim?: { id: string } | null } }
      communityPointsSettings?: { isEnabled: boolean }
    }
  }
}

/** Accept only a single opaque Twitch reward, claim or emote ID. */
export const validId = (id?: string): id is string => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)

/** Both balances and prices can be zero. */
export const points = (n?: number | null): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

/** One room shares this record across the rewards panel and the optional bonus watcher. */
export type BonusGuard = {
  attempts: { ids: Set<string>, pending: boolean }
  confirmed: (points: number) => void
  stop: () => void
}

/** A late response can stop this viewer's checks even after the room unmounts.
 * Never transfer attempted claim IDs or a stopped check to another account. */
export const useBonusSession = (session: Session | undefined, automatic: boolean) => {
  const rooms = useMemo(() => new Map<string, BonusGuard['attempts']>(), [session])
  const [choice, setChoice] = useState<{ rooms: typeof rooms, viewer: string, stopped: boolean, manual?: boolean }>()
  useLayoutEffect(() => setChoice(undefined), [rooms])
  return { rooms, choice: choice?.rooms === rooms ? choice : undefined, setChoice, owner: session, automatic: !!session && automatic }
}

/** The same signed-in viewer shares one claim guard across eligible live channels. */
export type BonusSession = ReturnType<typeof useBonusSession>

const availableBonus = async (account: ChatAccount, viewer: ChatViewer) => {
  const { channelID } = viewer
  const { user, currentUser } = await account.query<Data>(bonusQuery, { channelID })
  const channel = user?.channel
  const wallet = channel?.self?.communityPoints
  if (currentUser?.id !== viewer.id || user?.id !== channelID || channel?.id !== channelID ||
    channel.communityPointsSettings?.isEnabled !== true || !wallet || !Object.hasOwn(wallet, 'availableClaim')) throw Error()
  const id = wallet.availableClaim?.id
  if (wallet.availableClaim && !validId(id)) throw Error()
  return id
}

/** Reserve only at dispatch. A manual claim can still be awaiting a response
 * after the panel closes and automatic checks resume. */
export const collectBonus = async (account: ChatAccount, viewer: ChatViewer, id: string, current: () => boolean, guard?: BonusGuard) => {
  const { channelID } = viewer
  const attempts = guard?.attempts
  let sent = false
  try {
    const { claimCommunityPoints: result } = await account.change<{
      claimCommunityPoints: { error: { code: string } | null, currentPoints: number, claim: { id: string } }
    }>('Claim your Channel Points bonus', claim, { input: { channelID, claimID: id } }, fresh => {
      if (!current() || fresh.id !== viewer.id || fresh.channelID !== channelID || attempts?.pending || attempts?.ids.has(id)) return false
      if (attempts) {
        attempts.ids.add(id)
        attempts.pending = true
      }
      sent = true
      return true
    }, async () => {
      if (!current() || await availableBonus(account, viewer) !== id) throw new ChatError('Bonus unavailable.')
    }, guard?.stop)
    if (result?.error) throw new ChatError('Reward unavailable.')
    if (result?.error !== null || result.claim?.id !== id || !points(result.currentPoints)) {
      throw new ChatError('Bonus unconfirmed. Check your balance.')
    }
    guard?.confirmed(result.currentPoints)
    return result.currentPoints
  } catch (error) {
    if (sent) guard?.stop()
    throw error
  } finally {
    if (attempts && sent) attempts.pending = false
  }
}

/** Only a visible, playing stream for the verified viewer can claim a free offer. */
export const useFreeBonuses = (account: ChatAccount | undefined, viewer: ChatViewer | undefined,
  video: HTMLVideoElement | undefined, onBalance: (balance: number) => void, session: BonusSession) => {
  const { rooms, choice, setChoice, automatic, owner } = session
  const attempts = useMemo(() => (viewer && rooms.get(viewer.channelID)) ||
    { ids: new Set<string>(), pending: false }, [rooms, account, viewer?.id, viewer?.channelID])
  const active = useRef<typeof attempts | undefined>(undefined)
  const selected = viewer && choice?.viewer === viewer.id ? choice : undefined
  const enabled = useMemo(() => automatic && !!selected && !selected.stopped && !!owner && !accessPaused(owner),
    [automatic, selected, owner])
  const guard = useMemo(() => ({
    attempts,
    confirmed: (balance: number) => { if (active.current === attempts) onBalance(balance) },
    stop: () => setChoice(latest => latest && latest === selected && !latest.stopped ? { ...latest, stopped: true } : latest),
  }), [attempts, selected, onBalance, setChoice])
  useLayoutEffect(() => {
    active.current = attempts
    if (account && viewer && automatic && !selected) {
      if (choice) rooms.clear()
      setChoice({ rooms, viewer: viewer.id, stopped: !!choice })
    }
    if (enabled && viewer) rooms.set(viewer.channelID, attempts)
    return () => { active.current = undefined }
  }, [account, attempts, choice, selected, enabled, automatic, rooms, viewer?.id, viewer?.channelID])
  useLayoutEffect(() => {
    if (!enabled || !owner || !account || !viewer || !video) return
    const stop = new AbortController()
    const { signal } = stop
    let timer: number | undefined
    let busy = false
    let revision = 0
    let wait = 30_000
    const schedule = (delay: number) => {
      timer = window.setTimeout(() => { timer = undefined; void check() }, delay)
    }
    const watching = () => !signal.aborted && !document.hidden && video.isConnected &&
      !video.paused && !video.ended && !video.seeking && video.readyState >= 3
    const check = async () => {
      if (!watching()) {
        revision++
        clearTimeout(timer)
        timer = undefined
        return
      }
      if (busy || timer != null) return
      if (accessPaused(owner)) return guard.stop()
      // The room's initial balance includes free offers. Do not open a second
      // account page just to repeat an empty result on every channel change.
      const next = !selected?.manual && viewer.noBonusAt ? viewer.noBonusAt + 30_000 - Date.now() : 0
      if (next > 0) return schedule(next)
      busy = true
      const ticket = revision
      const current = () => ticket === revision && watching()
      try {
        const id = await availableBonus(account, viewer)
        if (id && current() && !attempts.pending && !attempts.ids.has(id)) {
          if (accessPaused(owner)) return guard.stop()
          await collectBonus(account, viewer, id, current, guard)
        }
        wait = 30_000
      } catch (error) {
        // A no and another account are answers. FKN Desktop hides the page under its question, so a no can come after this check has ended.
        if (declined(error) || current() && error instanceof ChatError) return guard.stop()
        // A page of Twitch that did not load is asked again, less and less often.
        if (current()) wait = Math.min(wait * 2, 480_000)
      } finally {
        busy = false
      }
      if (watching()) schedule(wait)
    }
    document.addEventListener('visibilitychange', () => {
      // FKN Desktop shows the page again shortly before it hands over an answer. It can be a no that came too late for its check.
      if (document.hidden || busy || timer != null) void check()
      else schedule(1000)
    }, { signal })
    for (const event of ['playing', 'waiting', 'pause', 'ended', 'emptied', 'seeking', 'seeked']) {
      video.addEventListener(event, check, { signal })
    }
    void check()
    return () => { stop.abort(); clearTimeout(timer) }
  }, [account, viewer?.id, viewer?.channelID, video, enabled, guard, attempts, owner])
  return {
    guard, enabled, stopped: !!selected?.stopped,
    toggle: (on: boolean) => {
      if (on) retryAccess(owner, 'storage', 'evaluation', 'interaction')
      if (viewer && account) setChoice(on ? { rooms, viewer: viewer.id, stopped: false, manual: true } : undefined)
    },
  }
}
