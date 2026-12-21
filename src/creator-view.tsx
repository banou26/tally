import { useEffect, useState } from 'preact/hooks'
import { ArrowUpRight, Bell, BellRing, CalendarDays, ChevronRight, Play, Radio } from 'lucide-preact'
import type { Session } from './auth'
import { compactCount, previewURL } from './catalog'
import { ChannelAbout } from './channel-about'
import { ChannelActions, useChannelActions } from './channel-actions'
import { collection, continueWatching, entryKey, useCollection, type LibraryEntry, type Reminder } from './collection'
import type { useDirectory } from './directory'
import { VideoCard } from './discovery-video'
import { publicRecordingsPage, type ClipPeriod, type LibraryCard, type VideoType, type VideoSort } from './library'
import { OfflineHero } from './offline'
import { RecordingView, VideoOrder } from './recording-shelves'
import { Loading } from './loading'
import type { PurchaseIntent } from './purchase'
import { channelHref } from './routes'
import { schedule } from './schedule'
import { creatorTabs, type CreatorTab } from './sections'
import type { Channel } from './twitch'
import { Avatar, Verified } from './ui'
import './creator-view.css'

type Identity = {
  login: string, name: string, avatar?: string, verified?: boolean, description?: string, session?: Session
}
type OpenMedia = {
  remember: (entry: LibraryEntry) => void, onDownload: (entry: LibraryEntry) => void
}

const format = new Intl.DateTimeFormat(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', numberingSystem: 'latn',
})

const Schedule = ({ login, name, full }: Pick<Identity, 'login' | 'name'> & { full?: boolean }) => {
  const [rows, setRows] = useState<Reminder[]>()
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)
  const { reminders } = useCollection()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setRows(undefined)
    setFailed(false)
    void schedule(login, name, signal).then(data => {
      if (!signal.aborted) setRows(data)
    }, () => { if (!signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [login, name, attempt])
  if (!rows?.length) {
    if (!full) return null
    if (failed) return <p role="status">Couldn’t load the schedule. <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p>
    return <p role="status">{rows ? 'No upcoming broadcasts.' : 'Loading schedule…'}</p>
  }
  return <section class="creator-schedule"><h2>Coming up</h2>
    {rows.slice(0, full ? rows.length : 2).map(row => {
      const set = reminders.some(saved => saved.key === row.key)
      const Icon = set ? BellRing : Bell
      return <div key={row.key} class="schedule-item"><CalendarDays size={22} />
        <span><b>{row.title}</b><small>{format.format(row.starts)}</small></span>
        <button type="button" aria-pressed={set} onClick={() => collection.toggleReminder(row)}>
          <Icon size={16} />{set ? 'Reminder on' : 'Remind me'}
        </button>
      </div>
    })}
  </section>
}

/** The compact profile opens only when the viewer selects Channel. Widget frames remain opt-in. */
export const RoomChannel = (identity: Identity) => <div class="room-profile">
  <a href={'#/channel/' + identity.login} class="room-profile-link">
    <Avatar name={identity.name} src={identity.avatar} size={44} />
    <strong>{identity.name}{identity.verified && <Verified />}</strong><ArrowUpRight size={17} />
  </a>
  <ChannelAbout {...identity} />
  <Schedule {...identity} />
  <a class="room-link" href={'#/channel/' + identity.login + '/videos'}>All videos<ChevronRight size={17} /></a>
</div>

type ShelfProps = OpenMedia & Identity & {
  kind: 'videos' | 'clips', full?: boolean, exclude?: string
  onLatest?: (item?: LibraryCard) => void
}

/** Creator pages use public listings. Only an explicit playback or account action can open a connected view. */
export const CreatorShelf = ({ kind, login, name, avatar, verified, full, exclude, remember, onDownload, onLatest }: ShelfProps) => {
  const [type, setType] = useState<VideoType>('ARCHIVE')
  const [sort, setSort] = useState<VideoSort>('TIME')
  const [period, setPeriod] = useState<ClipPeriod>('ALL_TIME')
  const [more, setMore] = useState(false)
  const [retry, setRetry] = useState(0)
  const [failed, setFailed] = useState(false)
  const [page, setPage] = useState<Awaited<ReturnType<typeof publicRecordingsPage>>>()
  const state = useCollection()
  const resume = continueWatching(state)
  const clips = kind === 'clips'
  const channelLink = '#/channel/' + login
  useEffect(() => {
    const current = new AbortController()
    const { signal } = current
    setFailed(false)
    if (!more) setPage(undefined)
    void publicRecordingsPage({ login, kind }, { type, sort, period, limit: more ? 100 : 48 }, signal)
      .then(result => { if (!signal.aborted) setPage(result) }, () => { if (!signal.aborted) setFailed(true) })
    return () => current.abort()
  }, [kind, login, type, period, sort, more, retry])
  useEffect(() => {
    if (!full && type === 'ARCHIVE' && sort === 'TIME') onLatest?.(page?.items[0])
  }, [full, page, onLatest, type, sort])
  const rows = page?.items.filter(row => row.target.id !== exclude).map(item => {
    const progress = resume.find(row => entryKey(row.target) === entryKey(item.target))
    return { ...item, target: progress?.target ?? item.target, progress: progress?.progress, channel: login, name, avatar, verified }
  })
  const cards = (entries: LibraryEntry[]) => <div class={'media-grid' + (state.settings.compact ? ' dense' : '')}>
    {entries.map(entry => <VideoCard key={entry.target.id} remember={remember} onDownload={onDownload} entry={entry} />)}
  </div>
  if (!full && (failed || !rows?.length)) return null
  return <section class="creator-shelf">
    {!full ? <div class="section-heading">
      <h2>{exclude ? 'From this channel' : clips ? 'Clips from chat' : 'Recent broadcasts'}</h2>
      <a class="more-link" href={exclude ? channelLink : channelLink + '/' + kind}>
        {exclude ? 'See channel' : clips ? 'All clips' : 'All videos'}<ChevronRight size={15} />
      </a>
    </div> : <div class="creator-filters">
      {clips ? <select aria-label="Clip period" value={period} onChange={e => { setMore(false); setPeriod(e.currentTarget.value as ClipPeriod) }}>
        <option value="ALL_TIME">All time</option><option value="LAST_MONTH">Last 30 days</option>
        <option value="LAST_WEEK">Last 7 days</option><option value="LAST_DAY">Last 24 hours</option>
      </select> : <>
        <select aria-label="Video type" value={type} onChange={e => { setMore(false); setType(e.currentTarget.value as VideoType) }}>
          <option value="ARCHIVE">Past broadcasts</option><option value="HIGHLIGHT">Highlights</option><option value="UPLOAD">Uploads</option>
        </select>
        <VideoOrder value={sort} change={value => { setMore(false); setSort(value) }} />
      </>}
    </div>}
    {failed ? <p role="status">Couldn’t load {kind}. <button onClick={() => setRetry(n => n + 1)}>Retry</button></p>
      : !rows ? <Loading kind="library" label={'Loading ' + kind} />
        : !rows.length ? <p role="status">No {kind}.</p>
          : full && !clips ? <RecordingView entries={rows} cards={cards} /> : cards(full ? rows : rows.slice(0, 4))}
    {full && page?.hasMore && !more && <div class="expand-row"><button onClick={() => setMore(true)}>Show more</button></div>}
  </section>
}

type CreatorProps = OpenMedia & {
  tab: CreatorTab, login: string, profile?: Channel, offline?: boolean, session?: Session,
  directory: ReturnType<typeof useDirectory>, expire: () => void, revoke: () => void, signIn: () => void,
  connecting: boolean, purchase: (intent: PurchaseIntent) => void
}

/** A creator destination is separate from playing a channel. A docked video can keep playing here. */
export const CreatorPage = ({ tab, login, profile, offline, session, directory, expire, revoke, signIn, connecting, purchase, ...media }: CreatorProps) => {
  const [failed, setFailed] = useState('')
  const [latest, setLatest] = useState<LibraryCard>()
  const { settings } = useCollection()
  const creator = profile ?? directory.known.find(row => row.login === login)
  const identity = { login, name: creator?.name || login, avatar: creator?.avatar, verified: creator?.verified }
  const actions = useChannelActions({
    session, login, known: directory.isFollowing(login), connecting, chat: false,
    expire, revoke, hydrate: directory.hydrateAccount, subscribable: creator?.subscribable,
    record: (state, rail) => directory.reconcile(creator ?? {
      ...identity, thumbnail: '', live: false, title: '', game: '', viewers: '',
    }, state.following, rail),
  })
  const home = tab === 'home'
  const live = !offline && creator?.live
  const banner = live ? previewURL(login, 1280) : creator?.banner || creator?.offlineImage
  const details = [creator?.game, live && (settings.hideCounts ? 'Live' : creator.viewers && compactCount(creator.viewers) + ' watching now')]
  return <main class="directory creator-page">
    {offline && home ? <OfflineHero login={login} name={identity.name} banner={creator?.banner}
      fallback={creator?.offlineImage} latest={latest}
      remember={item => media.remember({ ...item, ...identity, channel: login })} /> : <div class="creator-banner">
      {banner && failed !== banner && <img alt="" src={banner} referrerPolicy="no-referrer" onError={() => setFailed(banner)} />}
      {offline ? <strong>Offline</strong> : <a class="primary" href={channelHref(login)}>
        {live ? <><Play size={16} fill="currentColor" />Watch live</> : <><Radio size={16} />Open stream</>}
      </a>}
    </div>}
    <div class="creator-identity">
      <Avatar name={identity.name} src={identity.avatar} size={74} />
      <div><h1><span title={identity.name}>{identity.name}</span>{identity.verified && <Verified />}</h1>
        <small>{offline ? 'Offline' : details.filter(Boolean).join(' · ')}</small></div>
      <ChannelActions login={login} state={actions} signIn={signIn} overlay={false} purchase={purchase}
        channelName={identity.name} subscribable={actions.subscribed || creator?.subscribable} creator />
    </div>
    <nav class="tab-strip" aria-label="Channel sections">
      {Object.entries(creatorTabs).map(([key, label]) =>
        <a key={key} href={'#/channel/' + login + (key === 'home' ? '' : '/' + key)}
          aria-current={key === tab ? 'page' : undefined}>{label}</a>)}
    </nav>
    {(home || tab === 'videos') && <CreatorShelf key={tab} {...identity} {...media} kind="videos" full={!home} onLatest={setLatest} />}
    {(home || tab === 'clips') && <CreatorShelf {...identity} {...media} kind="clips" full={!home} />}
    {(home || tab === 'schedule') && <Schedule {...identity} full={!home} />}
    {tab === 'about' && <ChannelAbout {...identity} description={creator?.description} session={session} />}
  </main>
}
