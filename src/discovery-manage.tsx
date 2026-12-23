import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ArrowUp, Bell, BellDot, BellOff, BellRing, Check, EllipsisVertical, Eye, EyeOff, Heart, Pin, PinOff, Play, Radio } from 'lucide-preact'
import type { Session } from './auth'
import { compactCount } from './catalog'
import { collection, useCollection } from './collection'
import type { useDirectory } from './directory'
import { FilterField, ordered } from './discovery-filters'
import { channelAction, levels, type NotificationLevel } from './relationship'
import { channelHref, shareLink } from './routes'
import { Sheet } from './sheet'
import type { Channel } from './twitch'
import { Avatar, CopyLink, Menu, Verified } from './ui'

type Request = 'unfollow' | 'notifications' | NotificationLevel
type Confirmation = { row: Channel, kind: 'unfollow' | 'alerts' }
const icons = { personalized: BellDot, always: BellRing, off: BellOff, live: Radio }
const modes = Object.keys(levels) as NotificationLevel[]

/** Read a single channel's bell only on request. A list render never opens an account attachment. */
export const useManage = ({ directory, session, expire, revoke }: {
  directory: ReturnType<typeof useDirectory>, session?: Session, expire?: () => void, revoke?: () => void,
}) => {
  const request = useRef<AbortController | undefined>(undefined)
  const [confirm, setConfirm] = useState<Confirmation>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [denied, setDenied] = useState(false)
  const [removed, setRemoved] = useState<string[]>([])
  const [alerts, setAlerts] = useState<Record<string, NotificationLevel>>({})
  useLayoutEffect(() => {
    setRemoved([])
    setAlerts({})
    setConfirm(undefined)
    setBusy(false)
    setNotice('')
    setDenied(false)
    return () => { request.current?.abort(); request.current = undefined }
  }, [session])

  const change = async (row: Channel, action: Request) => {
    if (!session || session.signal.aborted || request.current) return
    setConfirm(undefined)
    const controller = new AbortController()
    request.current = controller
    const signal = AbortSignal.any([controller.signal, session.signal])
    setBusy(true)
    setNotice(action === 'notifications' ? 'Checking alerts…' : 'Updating ' + row.name + '…')
    try {
      const result = await channelAction(session, row.login, action, signal, () => {}, () => {},
        { allowed: () => false, ready: () => {}, show: () => {} })
      if (signal.aborted) return
      if (action === 'unfollow' && !result.following) {
        directory.reconcile(row, false)
        setRemoved(old => [...old, row.login])
        if (collection.read().hidden.includes(row.login)) collection.toggleHidden(row.login)
        if (collection.read().pins.includes(row.login)) collection.togglePin(row.login)
        setNotice('Unfollowed ' + row.name + '.')
      } else if (result.notifications) {
        const level = result.notifications
        setAlerts(old => ({ ...old, [row.login]: level }))
        if (action === 'notifications') {
          setNotice('')
          setConfirm({ kind: 'alerts', row })
        } else setNotice(row.name + ' alerts · ' + levels[level])
      } else setNotice('Change not confirmed.')
    } catch (error) {
      if (signal.aborted) return
      const issue = error as { status?: number, name?: string, category?: string }
      if (issue?.status === 401) return expire?.()
      const refused = issue?.status === 403 || issue?.name === 'PermissionDeniedError'
      if (refused && issue.category === 'storage') {
        setDenied(true)
        setAlerts({})
        setNotice('')
        if (revoke) revoke()
        else directory.revoke()
      } else setNotice(refused ? 'Permission declined.' : action === 'notifications' ? 'Notifications unavailable.' : 'Change not confirmed.')
    } finally {
      if (request.current === controller) {
        request.current = undefined
        setBusy(false)
      }
    }
  }
  const cancel = () => {
    request.current?.abort()
    request.current = undefined
    setBusy(false)
    setNotice('')
    setConfirm(undefined)
  }
  const onAlerts = (row: Channel) => void change(row, 'notifications')
  const onUnfollow = (row: Channel) => { if (!busy) setConfirm({ kind: 'unfollow', row }) }
  const controls = <>
    {notice && <div class="manage-notice" role="status">
      <span>{notice}</span>
      <button type="button" onClick={cancel}>{busy ? 'Cancel' : 'Dismiss'}</button>
    </div>}
    {confirm && <Sheet title={confirm.kind === 'alerts' ? 'Alerts for ' + confirm.row.name : 'Unfollow ' + confirm.row.name + '?'} close={cancel}>
      {confirm.kind === 'unfollow' ? <div class="confirm-unfollow">
        <button type="button" onClick={cancel}>Cancel</button>
        <button type="button" onClick={() => void change(confirm.row, 'unfollow')}>Unfollow</button>
      </div> : <div class="alert-levels">{modes.map(level => {
        const Icon = icons[level]
        const active = alerts[confirm.row.login] === level
        return <button type="button" class="sheet-link" key={level} aria-pressed={active} onClick={() => active ? cancel() : void change(confirm.row, level)}>
          <Icon size={18} />{levels[level]}{active && <Check size={18} />}
        </button>
      })}</div>}
    </Sheet>}
  </>
  return { controls, busy, alerts, removed, onAlerts, onUnfollow, denied, retry: () => { setDenied(false); directory.retry() } }
}

type PersonProps = { row: Channel, pinned: boolean, manage: ReturnType<typeof useManage> }

const Person = ({ row, pinned, manage }: PersonProps) => {
  const { hidden, pins, settings } = useCollection()
  const { login, name, game, live, viewers } = row
  const quiet = hidden.includes(login)
  const PinIcon = pinned ? PinOff : Pin
  const EyeIcon = quiet ? EyeOff : Eye
  const level = manage.alerts[login]
  const BellIcon = level ? icons[level] : Bell
  const pin = (pinned ? 'Unpin ' : 'Pin ') + name
  const hide = (quiet ? 'Show ' : 'Hide ') + name
  return <div class="person-card">
    <a class="person" href={'#/channel/' + login}>
      <Avatar name={name} src={row.avatar} size={42} />
      <span><strong data-channel={login}>{name}{row.verified && <Verified />}</strong>{game && <small>{game}</small>}</span>
    </a>
    <span class="person-count">{quiet ? 'Hidden' : !live ? 'Offline' :
      !settings.hideCounts && viewers ? compactCount(viewers) + ' watching' : 'Live'}</span>
    {pinned && pins[0] !== login && <button type="button" class="icon-button" aria-label={'Move ' + name + ' up'}
      title="Move up" onClick={() => collection.movePin(login, -1)}><ArrowUp size={16} /></button>}
    <button type="button" class="icon-button" aria-pressed={pinned} aria-label={pin} title={pin}
      onClick={() => collection.togglePin(login)}><PinIcon size={18} /></button>
    <button type="button" class="icon-button" aria-label={'Alerts for ' + name} title={level ? levels[level] : 'Channel alerts'}
      disabled={manage.busy} onClick={() => manage.onAlerts(row)}><BellIcon size={18} /></button>
    <button type="button" class="icon-button" aria-pressed={quiet} aria-label={hide} title={hide}
      onClick={() => collection.toggleHidden(login)}><EyeIcon size={18} /></button>
    <button type="button" class="icon-button" aria-label={'Unfollow ' + name} title="Unfollow"
      aria-pressed="true" disabled={manage.busy} onClick={() => manage.onUnfollow(row)}><Heart size={18} /></button>
    <Menu className="person-links" name={'More about ' + name} icon={<EllipsisVertical size={16} />}>
      <a href={channelHref(login)}><Play size={16} />{live ? 'Watch live' : 'Open stream'}</a>
      <CopyLink href={shareLink({ kind: 'live', id: login })} />
    </Menu>
  </div>
}

/** Hidden rows stay searchable here even when excluded from every live shelf. */
export const People = ({ channels, manage, more, loading }: {
  channels: Channel[], manage: ReturnType<typeof useManage>, more?: () => void, loading?: boolean,
}) => {
  const { pins, settings: { channelColumns, channelRows } } = useCollection()
  const [filter, setFilter] = useState('')
  const area = useRef<HTMLDivElement>(null)
  const [capacity, setCapacity] = useState(1)
  const [pages, setPages] = useState(1)
  useLayoutEffect(() => {
    const root = area.current!
    const measure = () => setCapacity(Math.max(1, Math.floor((root.clientWidth + 24) / (480 + 24))))
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    measure()
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => setPages(1), [filter, channelColumns, channelRows])
  const columns = Math.min(capacity, channelColumns || capacity)
  const term = filter.trim().toLowerCase()
  const matches = channels.filter(row => [row.name, row.login, row.game].some(text => text.toLowerCase().includes(term)))
  const pinned = ordered(matches.filter(row => pins.includes(row.login)), '', pins)
  const others = matches.filter(row => !pins.includes(row.login))
  const limit = channelRows ? pages * columns * channelRows : others.length
  const people = (rows: Channel[], pinned: boolean) => <div class="people-grid">
    {rows.map(row => <Person key={row.login} row={row} pinned={pinned} manage={manage} />)}
  </div>
  return <div ref={area} class="following-people" style={{ '--people-columns': columns }}>
    <div class="people-options">
      <FilterField name="Filter followed channels" placeholder="Find in my channels" term={filter} change={setFilter} />
      <label>Per row<select aria-label="Channels per row" value={channelColumns}
        onChange={event => collection.configure({ channelColumns: Number(event.currentTarget.value) })}>
        <option value="0">Auto</option>
        {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}
      </select></label>
      <label>Rows<input type="number" aria-label="Rows per page" min="1" max="100" placeholder="All"
        value={channelRows || ''} onInput={event => {
          const n = event.currentTarget.valueAsNumber
          collection.configure({ channelRows: Number.isFinite(n) ? Math.max(1, Math.min(100, Math.round(n))) : 0 })
        }} /></label>
    </div>
    {!!pinned.length && <>
      <div class="directory-controls"><h2>Pinned</h2><small>{pinned.length} {pinned.length === 1 ? 'channel' : 'channels'}</small></div>
      {people(pinned, true)}
    </>}
    {!!others.length && <>
      <div class="directory-controls"><h2>{pins.length ? 'More channels' : 'Followed channels'}</h2></div>
      {people(others.slice(0, limit), false)}
    </>}
    {!matches.length && <p class="no-results" role="status">No matching channels.</p>}
    {(limit < others.length || more) && <div class="expand-row">
      <button type="button" disabled={loading} onClick={() => {
        if (limit >= others.length) more?.()
        if (channelRows) setPages(value => value + 1)
      }}>{loading ? 'Loading…' : channelRows ? 'Show more rows' : 'Show more'}</button>
    </div>}
  </div>
}
