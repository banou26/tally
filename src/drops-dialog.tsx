import { Check, ChevronRight, ExternalLink, Gamepad2, Gift, RefreshCw, Search } from 'lucide-preact'
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { refusal, retryAccess, type Session } from './auth'
import { isFatalFrameError } from './card-fields'
import { declined } from './chat/account'
import { campaignGroups, twitchDrops, type Campaign, type ClaimedDrop, type DropChoice, type DropList, type DropView } from './drops'
import { Sheet } from './sheet'
import './drops.css'

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', numberingSystem: 'latn' })
const inventory = '#/drops/inventory'
const campaigns = '#/drops/campaigns'
const uncertain = 'Claim not confirmed. Check Inventory.'

const schedule = ({ start, end }: Campaign) => {
  const now = Date.now()
  return start && start > now ? 'Starts ' + date.format(start) : end && (end <= now ? 'Ended ' : 'Ends ') + date.format(end)
}

const Cover = ({ game, cover }: Pick<Campaign, 'game' | 'cover'>) => <span class="drop-cover">
  <Gamepad2 size={22} aria-hidden="true" />
  {cover && <img key={cover} alt={game} loading="lazy" referrerPolicy="no-referrer" src={cover}
    onError={event => { event.currentTarget.hidden = true }} />}
</span>

const Summary = ({ campaign }: { campaign: Campaign }) => {
  const { name, game, cover } = campaign
  const when = schedule(campaign)
  return <span class="drop-summary">
    <Cover game={game} cover={cover} />
    <span><strong>{name}</strong>
      <small>{game && game !== name && <span>{game}</span>}{when && <span>{when}</span>}</small>
    </span>
  </span>
}

const Artwork = ({ icon }: { icon: string }) => <span class="drop-icon">
  <Gift size={22} aria-hidden="true" />
  {icon && <img key={icon} loading="lazy" alt="" referrerPolicy="no-referrer" src={icon} onError={event => { event.currentTarget.hidden = true }} />}
</span>

const Campaigns = ({ groups, busy, select }: {
  groups: ReturnType<typeof campaignGroups>, busy: boolean, select?: (id: string) => void
}) => <ul class="drop-catalog">
  {groups.map(({ game, cover, rows }) => <li key={game}>
    <section class="drop-game" aria-label={game}>
      <header>
        <Cover game={game} cover={cover} />
        <div><h2>{game}</h2><small>{rows.length} {rows.length === 1 ? 'campaign' : 'campaigns'}</small></div>
      </header>
      <ul class="drop-offers">
        {rows.map(row => <li key={row.id}>
          <button type="button" disabled={busy} aria-haspopup="dialog" onClick={() => select?.(row.id)}>
            <strong>{row.name}</strong><small>{schedule(row)}</small><ChevronRight size={16} aria-hidden="true" />
          </button>
          {!!row.rewards.length && <ul class="drop-prizes" aria-label={'Rewards for ' + row.name}>
            {row.rewards.map(item => <li key={item.id}>
              <Artwork icon={item.icon} />
              <span>{item.name}</span>
              <small>{item.goals.map(({ unit, total }) => total + ' ' + (unit === 'subs' && total === 1 ? 'sub' : unit)).join(' · ')}</small>
            </li>)}
          </ul>}
        </li>)}
      </ul>
    </section>
  </li>)}
</ul>

const Claimed = ({ items }: { items?: ClaimedDrop[] }) => <>
  <h2>Claimed</h2>
  {!items ? <p class="drop-message">Couldn’t load claimed rewards. Refresh Drops.</p> :
    !items.length ? <p class="sheet-empty">No claimed rewards.</p> :
      <ul class="drop-history">{items.map(item => <li key={item.id}>
        <Artwork icon={item.icon} />
        <div><strong>{item.name}{item.count > 1 && ' × ' + item.count}</strong>
          <small>{[item.game, item.awarded && date.format(item.awarded)].filter(Boolean).join(' · ')}</small>
        </div>
      </li>)}</ul>}
</>

type Access = { session: Session, signIn: () => void }

/** A visibility change during a read deserves a fresh count once it finishes. Only reads can repeat. */
const useDrops = (session: Session, view: DropView, explicit: boolean) => {
  const [list, setList] = useState<DropList>()
  const [busy, setBusy] = useState(true)
  const [message, setMessage] = useState('')
  const [guest, setGuest] = useState(false)
  const request = useRef<(choice?: DropChoice) => void>(undefined)
  useLayoutEffect(() => {
    const cancel = new AbortController()
    const signal = AbortSignal.any([cancel.signal, session.signal])
    const api = twitchDrops(session, signal)
    let timer: ReturnType<typeof setTimeout> | undefined
    let current: DropList | undefined
    let pending = false
    let again = false
    let watching = false
    // The inventory can lag behind a successful claim. Keep the receipt only for this view.
    const confirmed = new Map<string, string>()
    const update = async (choice?: DropChoice, automatic = false) => {
      if (pending || signal.aborted) return
      pending = true
      setBusy(true)
      clearTimeout(timer)
      if (!automatic) {
        retryAccess(session, 'storage', 'evaluation')
        if (choice) retryAccess(session, 'interaction')
      }
      let accepted = false
      try {
        if (choice && current) {
          accepted = await api.claim(view, current.viewer, choice)
          if (accepted && choice.reward.instance) confirmed.set(choice.reward.instance, current.viewer)
        }
        const next = await api.read(view)
        if (signal.aborted) return
        if (current && current.viewer !== next.viewer) {
          confirmed.clear()
          if (choice) throw Error('Account changed.')
        }
        for (const campaign of next.campaigns) {
          for (const reward of campaign.rewards) {
            if (reward.instance && confirmed.get(reward.instance) === next.viewer) reward.claimed = true
          }
        }
        current = next
        watching = view !== 'campaigns'
        setList(next)
        setGuest(false)
        if (choice) {
          const fresh = next.campaigns.find(row => row.id === choice.campaign)?.rewards.find(row => row.id === choice.reward.id)
          setMessage(accepted || fresh?.claimed ? 'Claimed ' + choice.reward.name : uncertain)
        } else setMessage('')
      } catch (error) {
        if (signal.aborted) return
        // A transient read failure must not end an already active refresh cycle. Clear the old
        // account's rows until a new read confirms them. Stop on a refusal, logout or failed action.
        if (choice || isFatalFrameError(error) || declined(error)) watching = false
        current = undefined
        setList(undefined)
        const expired = error instanceof Error && 'status' in error && error.status === 401
        setGuest(expired)
        setMessage(expired ? 'Sign in to Twitch to continue.' : declined(error) ? refusal('Permission declined.') :
          accepted ? 'Claimed. Refresh Drops to update progress.' : choice ? uncertain : 'Couldn’t load Drops. Try again.')
      } finally {
        pending = false
        if (!signal.aborted) {
          setBusy(false)
          if (watching && !document.hidden) {
            if (again) {
              again = false
              void update(undefined, true)
            } else timer = setTimeout(refresh, 30_000)
          }
        }
      }
    }
    const refresh = () => {
      clearTimeout(timer)
      if (document.hidden) return
      if (pending) again = true
      else if (watching) void update(undefined, true)
    }
    request.current = update
    document.addEventListener('visibilitychange', refresh, { signal })
    setList(undefined)
    setMessage('')
    setGuest(false)
    void update(undefined, !explicit)
    return () => { cancel.abort(); clearTimeout(timer) }
  }, [session, view, explicit])
  return { list, message, busy, guest, request }
}

/** Show only a time goal supplied by Twitch for the game currently on screen. */
export const LiveDrop = ({ session, game }: { session: Session, game: string }) => {
  const { list } = useDrops(session, 'progress', false)
  for (const row of list?.campaigns ?? []) {
    if (row.game.toLowerCase() !== game.toLowerCase()) continue
    for (const reward of row.rewards) {
      if (reward.claimed) continue
      const goal = reward.goals.find(item => item.unit === 'min' && item.value < item.total)
      if (goal) return <span class="watch-drop" title={reward.name}>Twitch · {goal.value} / {goal.total} min</span>
    }
  }
  return null
}

const Drops = ({ view, session, signIn, close, select }: Access & {
  view: DropView, close?: () => void, select?: (id: string) => void
}) => {
  const [filter, setFilter] = useState('')
  const { list, busy, message, guest, request } = useDrops(session, view, !!close)
  const browse = view === 'campaigns'
  const rows = list?.campaigns
  const groups = useMemo(() => browse && rows ? campaignGroups(rows, filter) : [], [browse, rows, filter])
  return <div class="drops" aria-busy={busy}>
    <div class="drops-bar">
      {close ? <><strong>{view === 'progress' ? 'In progress' : 'Campaign'}</strong>
        <a href={campaigns} onClick={close}>All campaigns</a></> :
        <nav class="directory-tabs" aria-label="Drops">
          <a href={inventory} aria-current={view === 'inventory' ? 'page' : undefined}>Inventory</a>
          <a href={campaigns} aria-current={browse ? 'page' : undefined}>All campaigns</a>
        </nav>}
      <button type="button" class="icon-button" aria-label="Refresh Drops" disabled={busy} onClick={() => request.current?.()}>
        <RefreshCw size={17} />
      </button>
    </div>
    {browse && <label class="drop-filter"><Search size={16} aria-hidden="true" />
      <input type="search" placeholder="Search campaigns" aria-label="Search campaigns"
        value={filter} onInput={event => setFilter(event.currentTarget.value)} /></label>}
    {message && <p class="drop-message" role="status">{message}</p>}
    {guest && <button type="button" class="primary" onClick={signIn}>Sign in</button>}
    {busy && !rows && <p role="status" class="drop-message">Loading Drops…</p>}
    {view === 'inventory' && list && <h2>In progress</h2>}
    {!busy && rows && !(browse ? groups : rows).length && <p class="sheet-empty">{browse ? 'No campaigns found.' :
      typeof view === 'string' ? 'No Drops in progress.' : 'Campaign unavailable.'}</p>}
    {browse ? <Campaigns groups={groups} busy={busy} select={select} /> :
      <div class="drop-progress">{rows?.map(row =>
        <section class="drop-campaign" key={row.id} aria-label={row.name}>
          <Summary campaign={row} />
          {row.rewards.map(reward => <div key={reward.id} class="drop-reward">
            <Artwork icon={reward.icon} />
            <div>
              <strong>{reward.name}</strong>
              {!reward.claimed && reward.goals.map(({ total, value, unit }) => <label key={unit}>
                <progress max={total} value={value} aria-label={reward.name + ' ' + unit} />
                <span>{value} / {total} {unit}</span>
              </label>)}
            </div>
            {reward.claimed ? <span class="drop-claimed"><Check size={15} />Claimed</span> : reward.instance &&
              <button type="button" class="primary" disabled={busy} aria-label={'Claim ' + reward.name}
                onClick={() => request.current?.({ campaign: row.id, reward })}>Claim</button>}
          </div>)}
          {!row.rewards.length && <p class="drop-message">No rewards available.</p>}
          {row.connect && <a class="drop-connect" href={row.connect} rel="noopener noreferrer" target="_blank">
            Connect game account<ExternalLink size={14} aria-hidden="true" /></a>}
        </section>)}</div>}
    {view === 'inventory' && list && <Claimed items={list.claimed} />}
    {close && <a class="sheet-link" href={inventory} onClick={close}>Inventory<ChevronRight size={16} /></a>}
  </div>
}

export const DropsDialog = ({ close, ...props }: Access & { view: DropView, close: () => void }) =>
  <Sheet title="Drops & Rewards" wide close={close}><Drops {...props} close={close} /></Sheet>

export const DropsPage = ({ tab, id, session, restoring, signIn, reconnect, select }: {
  tab: 'inventory' | 'campaigns', id?: string, session?: Session, restoring: boolean,
  signIn: { disabled: boolean, onClick: () => void }, reconnect: () => void, select: (id: string) => void
}) => {
  const view = useMemo(() => id ? { id } : tab, [id, tab])
  return <main class="directory drops-page">
    <h1>Drops &amp; Rewards</h1>
    {session ? <Drops session={session} view={view} signIn={reconnect} select={select} /> :
      restoring ? <p role="status">Loading Drops…</p> :
        <button type="button" class="primary" {...signIn}>Sign in to see Drops</button>}
  </main>
}
