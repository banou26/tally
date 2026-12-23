import type { ButtonHTMLAttributes, ComponentChildren } from 'preact'
import { ChartNoAxesColumn, ChevronDown, Pin, Radio, Trophy } from 'lucide-preact'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { compactCount, publicQuery } from '../catalog'
import { chatError, ChatError, type ChatAccount, type ChatViewer } from './account'
import { useConfirmation } from './controls'
import { previewText } from './filters'
import { prependHistory, withOrigin, type Moderation, type Row } from './history'
import { classify, type Preferences } from './preferences'
import { contentFields, twitchHistory } from './recent'
import type { EmoteMap } from './emotes'
import { MessageText } from './messages'
import './events.css'

const pollFields = `id title status startedAt endedAt durationSeconds remainingDurationMilliseconds
  choices { id title votes { total } }`
const outcomes = 'outcomes { id title totalPoints totalUsers }'
const predictionFields = `id title status createdAt predictionWindowSeconds ${outcomes}`
const roomQuery = `query TallyRoomEvents($login: String!) {
  user(login: $login) {
    id login viewablePoll { ${pollFields} }
    channel {
      id
      pinnedChatMessages(first: 1, messageType: MOD) {
        edges { node { id type startsAt endsAt pinnedMessage {
          id deletedAt sentAt sourceChannel { id } ${contentFields} sender { id login displayName } senderBadges { setID version }
        } } }
      }
      activePredictionEvents { ${predictionFields} }
      lockedPredictionEvents { id title status ${outcomes} }
    }
  }
}`
const pollQuery = `query TallyPollCheck($login: String!) {
  currentUser { id }
  user(login: $login) {
    id login
    viewablePoll { ${pollFields} self { voter { id choices { pollChoice { id } votes { total } } } } }
  }
}`
const predictionQuery = `query TallyPredictionCheck($login: String!, $eventID: ID!) {
  currentUser { id predictionsSettings { hasAcceptedTOS } }
  user(login: $login) {
    id login
    channel {
      id predictionSettings { isEligibleForPredictions }
      self { communityPoints { balance } recentPredictions { id event { id } outcome { id } points } }
      activePredictionEvents { ${predictionFields} }
    }
  }
  predictionEvent(id: $eventID) { id self { restriction } }
}`
const voteMutation = `mutation TallyVoteInPoll($input: VoteInPollInput!) {
  voteInPoll(input: $input) { voter { id } error { code } }
}`
const predictMutation = `mutation TallyMakePrediction($input: MakePredictionInput!) {
  makePrediction(input: $input) { error { code } }
}`

type Option = { id: string, title: string, votes?: { total: number }, totalPoints?: number, totalUsers?: number }
type EventData = {
  id: string, title: string, status: string, startedAt?: string, endedAt?: string | null,
  durationSeconds?: number, remainingDurationMilliseconds?: number, choices?: Option[],
  createdAt?: string, predictionWindowSeconds?: number, outcomes?: Option[],
  self?: { voter?: { id?: string, choices?: { votes?: { total?: number } }[] } | null }
}
type PinData = { id: string, type: string, startsAt: string, endsAt: string | null, pinnedMessage?: { deletedAt?: string | null } }
type Entry = { event: { id: string }, outcome: { id: string }, points: number }
type Data = {
  user?: {
    id?: string, login?: string, viewablePoll?: EventData,
    channel?: {
      id?: string, pinnedChatMessages?: { edges?: { node?: PinData }[] },
      activePredictionEvents?: EventData[], lockedPredictionEvents?: EventData[],
      predictionSettings?: { isEligibleForPredictions?: boolean },
      self?: { communityPoints?: { balance: number }, recentPredictions?: Entry[] }
    }
  }
  currentUser?: { id?: string, predictionsSettings?: { hasAcceptedTOS?: boolean } }
  predictionEvent?: { id?: string, self?: { restriction?: string | null } }
}
type Kind = 'Poll' | 'Prediction'
type Ballot = {
  kind: Kind, id: string, title: string, closes?: number, key: string,
  choices: { id: string, title: string, count: number, users?: number }[]
}
type Room = { id: string, poll?: Ballot, prediction?: Ballot, pin?: { id: string, row: Row, ends: number } }
type Options = {
  emotes: EmoteMap
  signIn?: ButtonHTMLAttributes<HTMLButtonElement>
  account?: ChatAccount, viewer?: ChatViewer, login: string, prefs: Preferences, rows: Row[],
  moderation: Moderation[], muted?: string[], onPoints: (n: number) => void,
  hidden?: boolean, fallback?: ComponentChildren, actions?: ComponentChildren,
}

const id = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const title = (value: unknown) => typeof value === 'string' && value.length <= 256 && value.trim() ? previewText(value) : ''

const ballot = (kind: Kind, event: EventData | undefined, now: number): Ballot | undefined => {
  if (!event || !id(event.id) || !title(event.title)) return
  const poll = kind === 'Poll'
  let closes: number | undefined
  if (event.status === 'ACTIVE') {
    const seconds = poll ? event.durationSeconds : event.predictionWindowSeconds
    const start = Date.parse((poll ? event.startedAt : event.createdAt) ?? '')
    if (!count(seconds) || !seconds || !Number.isFinite(start) || start > now + 5000 || event.endedAt) return
    closes = start + seconds * 1000
    if (!Number.isSafeInteger(closes)) return
    if (poll && count(event.remainingDurationMilliseconds)) closes = Math.min(closes, now + event.remainingDurationMilliseconds)
    if (closes <= now) return
  } else if (poll || event.status !== 'LOCKED') return
  const items = poll ? event.choices : event.outcomes
  if (!Array.isArray(items) || items.length < 2 || items.length > (poll ? 5 : 10)) return
  const choices: Ballot['choices'] = []
  for (const item of items) {
    const total = poll ? item?.votes?.total : item?.totalPoints
    if (!count(total) || !id(item?.id) || !title(item.title) || choices.some(choice => choice.id === item.id)) return
    choices.push({ id: item.id, title: title(item.title), count: total, users: count(item.totalUsers) ? item.totalUsers : undefined })
  }
  // Preserve an explicit selection across count updates, never across a changed question or set of options.
  const key = JSON.stringify([kind, event.id, event.status, title(event.title), choices.map(item => [item.id, item.title])])
  return { kind, id: event.id, title: title(event.title), closes, choices, key }
}

/** All public data, including a pin outside the loaded chat history, must belong to this channel. */
export const roomEvents = ({ user }: Data, login: string, now: number): Room | undefined => {
  const channel = user?.channel
  if (user?.login !== login || typeof user.id !== 'string' || !/^[1-9]\d{0,19}$/.test(user.id) || channel?.id !== user.id) return
  const poll = ballot('Poll', user.viewablePoll, now)
  const prediction = ballot('Prediction', channel.activePredictionEvents?.[0], now)
    ?? ballot('Prediction', channel.lockedPredictionEvents?.[0], now)
  const pin = channel.pinnedChatMessages?.edges?.[0]?.node
  if (pin?.type === 'MOD' && id(pin.id) && Date.parse(pin.startsAt) <= now && pin.pinnedMessage?.deletedAt === null) {
    const ends = pin.endsAt === null ? Infinity : Date.parse(pin.endsAt)
    const [row] = twitchHistory([pin.pinnedMessage], channel.id)
    if (row && ends > now) return { id: user.id, poll, prediction, pin: { id: pin.id, row, ends } }
  }
  return { id: user.id, poll, prediction }
}

/** Prefer the live row and keep earlier moderation effective even after it leaves the rolling log. */
export const visiblePin = (pin: Row, { rows, moderation, prefs }: Pick<Options, 'rows' | 'moderation' | 'prefs'>) => {
  const live = rows.find(item => item.id === pin.id)
  if (live?.removed || moderation.some(event => event.type === 'delete' && event.id === pin.id)) return
  const message = live ? withOrigin(live, pin) : pin
  const row = live && !live.earlier ? message : prependHistory([], [message], moderation)[0]
  if (!row || row.removed || row.login !== pin.login || classify(row, prefs) === 'hidden') return
  return row
}

type Access = { reason?: string, prior?: string, used: number, balance: number, limit: number }
const unavailable = (reason: string): Access => ({ reason, used: 0, balance: 0, limit: 0 })

/** Account reads must still describe the same event and choices before enabling any action. */
export const participation = (data: Data, viewer: ChatViewer, event: Ballot, now: number): Access => {
  const user = data.user
  const channel = user?.channel
  const poll = event.kind === 'Poll'
  const fresh = ballot(event.kind, poll ? user?.viewablePoll : channel?.activePredictionEvents?.[0], now)
  if (data.currentUser?.id !== viewer.id || user?.id !== viewer.channelID || !fresh?.closes || fresh.key !== event.key) {
    return unavailable('Event unavailable.')
  }
  if (poll) {
    const voter = user.viewablePoll?.self?.voter
    const empty = voter?.id && Array.isArray(voter.choices) && voter.choices.every(choice => choice?.votes?.total === 0)
    if (voter !== null && !empty) return unavailable(voter?.id ? 'Voted' : 'Vote unavailable.')
    return { used: 0, balance: 0, limit: 0 }
  }
  const balance = channel?.self?.communityPoints?.balance
  const previous = channel?.self?.recentPredictions
  if (viewer.id === viewer.channelID || channel?.id !== viewer.channelID ||
    channel.predictionSettings?.isEligibleForPredictions !== true || data.predictionEvent?.id !== event.id ||
    data.predictionEvent.self?.restriction !== null || !count(balance) || !Array.isArray(previous)) {
    return unavailable('Prediction unavailable.')
  }
  if (data.currentUser.predictionsSettings?.hasAcceptedTOS !== true) return unavailable('Prediction terms required.')
  let used = 0
  let prior: string | undefined
  for (const entry of previous) {
    if (!entry?.event?.id) return unavailable('Prediction unavailable.')
    if (entry.event.id !== event.id) continue
    if (!count(entry.points) || !event.choices.some(item => item.id === entry.outcome?.id) ||
      (prior && prior !== entry.outcome.id)) return unavailable('Prediction unavailable.')
    prior = entry.outcome.id
    used += entry.points
  }
  return { used, balance, prior, limit: Math.max(0, Math.min(balance, 250_000 - used)) }
}

/** An empty field, a different outcome or a value above either remaining limit never submits. */
export const predictionAmount = (value: string, choice: string, access: Access) => {
  if (access.reason || !choice || access.prior && choice !== access.prior || !/^[1-9]\d{0,5}$/.test(value)) return
  const points = Number(value)
  if (points <= access.limit) return points
}

const checkAccess = async (account: ChatAccount, viewer: ChatViewer, login: string, event: Ballot) => {
  const poll = event.kind === 'Poll'
  const data = await account.query<Data>(poll ? pollQuery : predictionQuery, poll ? { login } : { login, eventID: event.id })
  if (data.user?.login !== login) throw new ChatError('Event unavailable.')
  return participation(data, viewer, event, Date.now())
}

/** One explicit confirmation, one mutation. Never infer a balance from a prediction request. */
export const submitBallot = async (account: ChatAccount, viewer: ChatViewer, login: string,
  event: Ballot, choice: string, amount: string, current: () => boolean) => {
  const poll = event.kind === 'Poll'
  const valid = (fresh: ChatViewer) => current() && fresh.id === viewer.id && fresh.channelID === viewer.channelID &&
    (poll || fresh.id !== fresh.channelID) && !!event.closes && event.closes > Date.now()
  if (!valid(viewer) || !event.choices.some(item => item.id === choice) || (poll && amount)) throw new ChatError('Action canceled.')
  const fresh = await checkAccess(account, viewer, login, event)
  if (fresh.reason) throw new ChatError(fresh.reason)
  if (!valid(viewer)) throw new ChatError('Action canceled.')
  const afterGrant = async () => {
    if (!valid(viewer)) throw new ChatError('Action canceled.')
    const confirmed = await checkAccess(account, viewer, login, event)
    if (confirmed.reason) throw new ChatError(confirmed.reason)
    if (!poll && (confirmed.used !== fresh.used || !predictionAmount(amount, choice, confirmed))) {
      throw new ChatError('Check your points.')
    }
  }
  const transaction = crypto.randomUUID().replaceAll('-', '')
  if (poll) {
    const input = { choiceID: choice, pollID: event.id, userID: viewer.id, voteID: transaction }
    const { voteInPoll } = await account.change<{ voteInPoll?: { voter?: { id: string }, error?: unknown } }>(
      'Cast one free vote in this poll', voteMutation, { input }, valid, afterGrant)
    if (voteInPoll?.error !== null || !voteInPoll.voter?.id) throw new ChatError('Vote unconfirmed.')
    return { message: 'Voted' }
  }
  const points = predictionAmount(amount, choice, fresh)
  if (!points) throw new ChatError('Check your points.')
  const input = { eventID: event.id, outcomeID: choice, points, transactionID: transaction }
  const { makePrediction } = await account.change<{ makePrediction?: { error?: unknown } }>(
    'Predict with ' + points + ' Channel Points', predictMutation, { input }, valid, afterGrant)
  if (makePrediction?.error !== null || !current()) throw new ChatError('Prediction unconfirmed.')
  const after = await checkAccess(account, viewer, login, event)
  if (after.reason || after.prior !== choice || after.used !== fresh.used + points) throw new ChatError('Prediction unconfirmed.')
  return { message: 'Predicted ' + points + (points === 1 ? ' point' : ' points'), balance: after.balance }
}

const Unpin = ({ account, id, done }: { account: ChatAccount, id: string, done: () => void }) => {
  const { pending, error, confirm } = useConfirmation()
  const [review, setReview] = useState(false)
  return <div class="room-submit">
    {error && <span role="alert">{error}</span>}
    {review ? <>
      <button type="button" disabled={pending} onClick={() => setReview(false)}>Cancel</button>
      <button type="button" disabled={pending} onClick={() => void confirm(async current => {
        const result = await account.change<{
          unpinChatMessage?: { unpinnedChatMessage?: { id: string }, error?: unknown }
        }>('Unpin the selected chat message', `mutation TallyUnpin($input: UnpinChatMessageInput!) {
          unpinChatMessage(input: $input) { unpinnedChatMessage { id } error { code } }
        }`, { input: { id, reason: 'UNPIN' } }, fresh => current() && fresh.mod)
        if (result.unpinChatMessage?.error || result.unpinChatMessage?.unpinnedChatMessage?.id !== id) {
          throw new ChatError('Unpin not confirmed.')
        }
        if (current()) done()
      })}>Confirm unpin</button>
    </> : <button type="button" onClick={() => setReview(true)}>Unpin</button>}
  </div>
}

const Pinned = ({ row, id, account, done, emotes, prefs }: Pick<Options, 'emotes' | 'prefs'> & {
  row: Row, id: string, account?: ChatAccount, done: () => void,
}) => {
  const [open, setOpen] = useState(false)
  const label = useId()
  return <div class="room-pin">
    <button type="button" class="room-summary" aria-label="Pinned message" aria-describedby={label}
      aria-expanded={open} onClick={() => setOpen(!open)}>
      <Pin size={15} aria-hidden="true" />
      {row.shared && <Radio size={14} role="img" aria-label="Shared chat" />}
      <span id={label}><bdi>{row.displayName}</bdi>: <bdi>
        <MessageText compact text={row.text} native={row.emotes} emotes={emotes} hideEmotes={prefs.hideEmotes} />
      </bdi></span>
      <ChevronDown size={15} aria-hidden="true" />
    </button>
    {open && account && <Unpin account={account} id={id} done={done} />}
  </div>
}

type BallotProps = Pick<Options, 'login' | 'account' | 'viewer' | 'onPoints' | 'signIn'> & { event: Ballot, now: number }
const EventCard = ({ login, account, viewer, event, now, onPoints, signIn }: BallotProps) => {
  const [open, setOpen] = useState(false)
  const [access, setAccess] = useState<Access>()
  const [choice, setChoice] = useState('')
  const [amount, setAmount] = useState('')
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const choices = useRef<HTMLDivElement>(null)
  const summary = useId()
  const poll = event.kind === 'Poll'
  const Icon = poll ? ChartNoAxesColumn : Trophy
  const seconds = event.closes ? Math.ceil((event.closes - now) / 1000) : 0
  const total = event.choices.reduce((sum, item) => sum + item.count, 0)
  const connected = account && viewer && event.closes && (poll || viewer.id !== viewer.channelID)
  useEffect(() => {
    if (!open || !connected || result || document.hidden) return
    let current = true
    void checkAccess(account, viewer, login, event).then(next => {
      if (current) setAccess(next)
    }, error => {
      if (current) setAccess(unavailable(chatError(error, 'Account unavailable.')))
    })
    return () => { current = false }
  }, [open, connected])

  const canChoose = connected && access && !access.reason && !result && (poll || access.limit > 0)
  const points = access && !poll ? predictionAmount(amount, choice, access) : undefined
  const send = async () => {
    const panel = choices.current
    if (!panel || !canChoose || !choice || pending.current || (!poll && !points)) return
    const current = () => choices.current === panel && panel.isConnected && !document.hidden &&
      panel.querySelector<HTMLInputElement>('input:checked')?.value === choice &&
      (poll || panel.querySelector<HTMLInputElement>('input[type=number]')?.value === amount)
    pending.current = true
    setBusy(true)
    try {
      const reply = await submitBallot(account, viewer, login, event, choice, amount, current)
      if (!current()) return
      if (reply.balance !== undefined) onPoints(reply.balance)
      setResult(reply.message)
    } catch (error) {
      if (current()) setResult(chatError(error, poll ? 'Vote unconfirmed.' : 'Prediction unconfirmed.'))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <div class="room-event">
    <button type="button" class="room-summary ballot-toggle" title={event.kind + ' · ' + event.title} aria-expanded={open} aria-label={event.kind}
      aria-describedby={summary} onClick={() => {
        if (!open) setAccess(undefined)
        setOpen(!open)
      }}>
      <Icon size={17} aria-hidden="true" />
      <span id={summary}><strong>{event.kind}</strong><bdi>{event.title}</bdi></span>
      {seconds ? <time dateTime={new Date(event.closes!).toISOString()}>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time>
        : <small>Locked</small>}
      <ChevronDown size={15} aria-hidden="true" />
    </button>
    {open && <div class="room-choices" ref={choices} role="group" aria-label={event.kind + ' choices'}>
      {event.choices.map(item => {
        const share = total ? Math.round(100 * item.count / total) : 0
        return <label key={item.id}>
          <span class="room-share" style={{ width: share + '%' }} />
          {canChoose && <input type="radio" name={summary} value={item.id} checked={choice === item.id} aria-label={item.title}
            disabled={busy || !!access?.prior && access.prior !== item.id} onChange={() => setChoice(item.id)} />}
          <bdi>{item.title}</bdi>
          <small title={item.users === undefined ? undefined : item.users + ' participants'}>
            {compactCount(String(item.count))} {poll ? item.count === 1 ? 'vote' : 'votes' : 'pts'} · {share}%
          </small>
        </label>
      })}
      {!!event.closes && signIn && <button type="button" class="primary" {...signIn}>
        {poll ? 'Sign in to vote' : 'Sign in to predict'}
      </button>}
      {canChoose && <div class="room-submit">
        {!poll && <input type="number" inputMode="numeric" min="1" max={access!.limit} step="1" placeholder="Points"
          aria-label="Channel Points" disabled={busy} value={amount} onInput={event => setAmount(event.currentTarget.value)} />}
        <button type="button" class="primary" disabled={busy || !choice || !poll && !points} onClick={() => void send()}>
          {poll ? 'Free vote' : points ? 'Predict with ' + points + (points === 1 ? ' point' : ' points') : 'Predict'}
        </button>
      </div>}
      {(result || access?.reason) && <small role="status">{result || access?.reason}</small>}
      {!poll && access && !access.reason && !result && <small>{access.limit.toLocaleString()} points available</small>}
    </div>}
  </div>
}

/** Keep the public refresh independent of account requests and stop it when chat is out of view. */
export const RoomEvents = (props: Options) => {
  const { login, viewer, account, onPoints, prefs } = props
  const root = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState<Room>()
  const [now, setNow] = useState(Date.now)
  useLayoutEffect(() => {
    setRoom(undefined)
    if (!/^[a-z0-9_]{1,25}$/.test(login)) return
    let timer: ReturnType<typeof setTimeout>
    let request: AbortController | undefined
    let visible = false
    let disposed = false
    let missed = false
    const refresh = async () => {
      const controller = request = new AbortController()
      let next: Room | undefined
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)])
        next = roomEvents(await publicQuery<Data>(roomQuery, { login }, signal), login, Date.now())
        missed = false
      } catch {
        if (controller.signal.aborted) return
        // A failed refresh cannot erase an open ballot or its deadline. A
        // second failure clears stale results and backs off.
        if (!missed) {
          missed = true
          timer = setTimeout(refresh, 10_000)
          return
        }
      }
      if (controller.signal.aborted) return
      setNow(Date.now())
      setRoom(next)
      timer = setTimeout(refresh, next ? 10_000 : 60_000)
    }
    const sync = () => {
      if (disposed) return
      clearTimeout(timer)
      request?.abort()
      if (!visible) setRoom(undefined)
      // FKN Desktop hides the page under its question. An open ballot waits there for the answer.
      else if (!document.hidden) timer = setTimeout(refresh, 1500)
    }
    const observer = new IntersectionObserver(entries => {
      visible = entries.at(-1)?.isIntersecting === true
      sync()
    })
    observer.observe(root.current!.parentElement!)
    document.addEventListener('visibilitychange', sync)
    return () => {
      disposed = true
      clearTimeout(timer)
      request?.abort()
      observer.disconnect()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [login])
  const ticking = !!(room?.poll?.closes || room?.prediction?.closes || Number.isFinite(room?.pin?.ends))
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  const pin = room?.pin && !props.muted?.includes(room.pin.row.login) && room.pin.ends > now && visiblePin(room.pin.row, props)
  const signed = !prefs.anonymous && viewer && viewer.channelID === room?.id ? viewer : undefined
  return <div class="room-events" ref={root} style={{ display: props.hidden ? 'none' : undefined }}>
    <div class="room-banner">
      {pin && room.pin ? <Pinned key={room.pin.id} row={pin} id={room.pin.id} emotes={props.emotes} prefs={prefs}
        account={signed?.mod && !pin.shared ? account : undefined}
        done={() => setRoom(old => old?.pin?.id === room.pin?.id ? { ...old!, pin: undefined } : old)} /> : props.fallback}
      {props.actions}
    </div>
    {[room?.poll, room?.prediction].map(event => event && (!event.closes || event.closes > now) &&
      <EventCard key={event.key + ':' + signed?.id} event={event} now={now} login={login}
        account={signed && account} viewer={signed} signIn={props.signIn} onPoints={onPoints} />)}
  </div>
}
