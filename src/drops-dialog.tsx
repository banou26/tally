import { Check, ChevronRight, ExternalLink, Gift, RefreshCw } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { refusal, retryAccess, type Session } from './auth'
import { declined } from './chat/account'
import { twitchDrops, type Campaign, type DropChoice, type DropList, type DropView } from './drops'
import { Sheet } from './sheet'
import './drops.css'

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', numberingSystem: 'latn' })
const Summary = ({ campaign }: { campaign: Campaign }) => {
  const { name, game, start, end } = campaign
  const now = Date.now()
  const when = start && start > now ? 'Starts ' + date.format(start) : end && (end <= now ? 'Ended ' : 'Ends ') + date.format(end)
  return <span><strong>{name}</strong>
    <small>{[game !== name && game, when].filter(Boolean).join(' · ')}</small>
  </span>
}

type Props = { session: Session, initial: DropView, close: () => void, signIn: () => void }
type Request = (next: DropView, choice?: DropChoice) => void

/** Only an open and visible panel keeps refreshing Twitch's progress. A refresh never repeats a claim. */
export const DropsDialog = ({ session, initial, close, signIn }: Props) => {
  const [view, setView] = useState<DropView>(initial)
  const [rows, setRows] = useState<Campaign[]>()
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(true)
  const [message, setMessage] = useState('')
  const [guest, setGuest] = useState(false)
  const request = useRef<Request>(undefined)

  useLayoutEffect(() => {
    const cancel = new AbortController()
    const signal = AbortSignal.any([cancel.signal, session.signal])
    const api = twitchDrops(session, signal)
    let timer: ReturnType<typeof setTimeout> | undefined
    let page = initial
    let current: DropList | undefined
    let pending = false
    // The inventory can lag behind a successful claim. Keep the receipt only for this open panel.
    const confirmed = new Map<string, string>()
    const update = async (next: DropView, choice?: DropChoice, automatic = false) => {
      if (pending || signal.aborted || (automatic && document.hidden)) return
      pending = true
      setBusy(true)
      clearTimeout(timer)
      if (!automatic) {
        retryAccess(session, 'storage', 'evaluation')
        if (choice) retryAccess(session, 'interaction')
        setGuest(false)
        setMessage('')
      }
      if (page !== next) {
        current = undefined
        page = next
        setView(page)
        setRows(undefined)
      }
      let accepted = false
      try {
        if (choice && current) {
          accepted = await api.claim(page, current.viewer, choice)
          if (accepted && choice.reward.instance) confirmed.set(choice.reward.instance, current.viewer)
        }
        const list = await api.read(page)
        if (signal.aborted) return
        if (current && current.viewer !== list.viewer) {
          confirmed.clear()
          setMessage('')
          if (choice) throw Error('Account changed.')
        }
        for (const campaign of list.campaigns) {
          for (const reward of campaign.rewards) {
            if (reward.instance && confirmed.get(reward.instance) === list.viewer) reward.claimed = true
          }
        }
        current = list
        setRows(list.campaigns)
        if (choice) {
          const fresh = list.campaigns.find(row => row.id === choice.campaign)?.rewards.find(row => row.id === choice.reward.id)
          setMessage(accepted || fresh?.claimed ? 'Claimed ' + choice.reward.name : 'Claim not confirmed. Check your Twitch inventory.')
        }
        if (page !== 'campaigns') timer = setTimeout(() => void update(page, undefined, true), 30_000)
      } catch (error) {
        if (signal.aborted) return
        current = undefined
        setRows(undefined)
        const expired = error instanceof Error && 'status' in error && error.status === 401
        setGuest(expired)
        setMessage(expired ? 'Sign in to Twitch to continue.' : declined(error) ? refusal('Permission declined.') :
          accepted ? 'Claimed. Refresh Drops to update progress.' :
          choice ? 'Claim not confirmed. Check your Twitch inventory.' : 'Couldn’t load Drops. Try again.')
      } finally {
        pending = false
        if (!signal.aborted) setBusy(false)
      }
    }
    request.current = update
    const visibility = () => {
      clearTimeout(timer)
      if (!document.hidden && current && page !== 'campaigns') void update(page, undefined, true)
    }
    document.addEventListener('visibilitychange', visibility, { signal })
    void update(initial)
    return () => { cancel.abort(); clearTimeout(timer) }
  }, [session, initial])

  const browse = view === 'campaigns'
  const term = filter.trim().toLowerCase()
  const visible = browse && term ? rows?.filter(row => (row.game + ' ' + row.name).toLowerCase().includes(term)) : rows
  const go = (next: DropView, choice?: DropChoice) => request.current?.(next, choice)
  return <Sheet title="Drops & Rewards" wide close={close}>
    <div class="drops" aria-busy={busy}>
      <div class="drops-bar">
        <div class="tab-strip">
          <button type="button" disabled={busy} aria-pressed={view === 'inventory'} onClick={() => go('inventory')}>In progress</button>
          <button type="button" disabled={busy} aria-pressed={browse} onClick={() => go('campaigns')}>All campaigns</button>
        </div>
        <button type="button" class="icon-button" aria-label="Refresh Drops" disabled={busy} onClick={() => go(view)}><RefreshCw size={17} /></button>
      </div>
      {browse && <input class="drop-filter" type="search" placeholder="Search campaigns" aria-label="Search campaigns"
        value={filter} onInput={event => setFilter(event.currentTarget.value)} />}
      {message && <p class="drop-message" role="status">{message}</p>}
      {guest && <button type="button" class="primary" onClick={signIn}>Sign in</button>}
      {busy && !rows && <p role="status" class="drop-message">Loading Drops…</p>}
      {!busy && visible?.length === 0 && <p class="sheet-empty">{browse ? 'No campaigns found.' :
        view === 'inventory' ? 'No Drops in progress.' : 'Campaign unavailable.'}</p>}
      {visible?.map(row => browse ?
        <button type="button" class="sheet-link" key={row.id} disabled={busy} onClick={() => go({ id: row.id })}>
          <Summary campaign={row} /><ChevronRight size={18} />
        </button> :
        <section class="drop-campaign" key={row.id} aria-label={row.name}>
          <Summary campaign={row} />
          {row.rewards.map(reward => <div key={reward.id} class="drop-reward">
            {reward.icon ? <img loading="lazy" referrerPolicy="no-referrer" alt="" src={reward.icon} /> : <Gift size={25} />}
            <div>
              <strong>{reward.name}</strong>
              {!reward.claimed && reward.goals.map(({ total, value, unit }) => <label key={unit}>
                <progress max={total} value={value} aria-label={reward.name + ' ' + unit} />
                <span>{value} / {total} {unit}</span>
              </label>)}
            </div>
            {reward.claimed ? <span class="drop-claimed"><Check size={15} />Claimed</span> : reward.instance &&
              <button type="button" class="primary" disabled={busy} aria-label={'Claim ' + reward.name}
                onClick={() => go(view, { campaign: row.id, reward })}>Claim</button>}
          </div>)}
          {!row.rewards.length && <p class="drop-message">No rewards available.</p>}
        </section>)}
      <a class="sheet-link" target="_blank" rel="noopener noreferrer" href="https://www.twitch.tv/drops/inventory">
        Twitch inventory<ExternalLink size={16} />
      </a>
    </div>
  </Sheet>
}
