import type { ComponentChildren } from 'preact'
import { ChevronRight, Heart, SlidersHorizontal, Users } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Session } from './auth'
import { collection, continueWatching, useCollection, type LibraryEntry } from './collection'
import { enrich, type useDirectory } from './directory'
import { Density, Language, matchesLanguage, ordered, roomHeading, Sort, type SortOrder } from './discovery-filters'
import { People, useManage } from './discovery-manage'
import { VideoCard } from './discovery-video'
import { Categories, Channels, Featured, GameLink, useSpotlight } from './featured'
import { FeedSettings, interests } from './feed-settings'
import { Genres, roomInGroup, type Genre } from './genres'
import { Loading } from './loading'
import { previewURL } from './catalog'
import { Sheet, openFromButton } from './sheet'
import { followingTabs, type Channel, type FollowingTab, type Recording } from './twitch'
import { Avatar } from './ui'
import './following.css'

type Props = {
  tab: FollowingTab
  directory: ReturnType<typeof useDirectory>
  remember: (video: Recording) => void
  onDownload?: (video: Recording, title?: string) => void
  session?: Session
  expire?: () => void
  revoke?: () => void
  openStories?: () => void
}

const destinations = Object.keys(followingTabs) as FollowingTab[]
const path = (tab: FollowingTab) => tab === 'overview' ? '#/following' : '#/following/' + tab

const FollowingTabs = ({ tab }: { tab: FollowingTab }) => {
  const navigation = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const bar = navigation.current!
    const item = bar.querySelector<HTMLElement>('[aria-current=page]')!
    const reveal = () => {
      if (item.offsetLeft < bar.scrollLeft || item.offsetLeft + item.offsetWidth > bar.scrollLeft + bar.clientWidth) {
        bar.scrollLeft = item.offsetLeft - (bar.clientWidth - item.offsetWidth) / 2
      }
    }
    reveal()
    const resize = new ResizeObserver(reveal)
    resize.observe(bar)
    return () => resize.disconnect()
  }, [tab])
  return <nav class="directory-tabs" aria-label="Following views" ref={navigation}>
    {destinations.map(value => <a key={value} href={path(value)} aria-current={value === tab ? 'page' : undefined}>
      {followingTabs[value]}
    </a>)}
  </nav>
}

const Customize = () => {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" class="feed-button customize" aria-label="Customize" aria-haspopup="dialog" onClick={openFromButton(() => setOpen(true))}>
      <SlidersHorizontal size={17} /><span>Customize</span>
    </button>
    {open && <Sheet title="Customize Following" close={() => setOpen(false)}><FeedSettings /></Sheet>}
  </>
}

const empty: Record<FollowingTab, string> = {
  overview: 'No updates from followed channels.', live: 'No followed channels are live.',
  games: 'No followed categories.', channels: 'No followed channels.', videos: 'No videos from followed channels.',
}

const recording = (entry: LibraryEntry): Recording | undefined => entry.target.kind === 'live' ? undefined :
  { ...entry, target: entry.target, duration: entry.duration ?? '' }

const Shelf = ({ title, entries, compact, remember, onDownload }: {
  title: string, entries: (LibraryEntry & { gameSlug?: string })[], compact?: boolean,
} & Pick<Props, 'remember' | 'onDownload'>) => {
  const { settings } = useCollection()
  if (!entries.length) return null
  return <section class={compact ? 'resume-panel' : 'recording-shelf'}>
    <div class="section-heading">
      <h2>{title}</h2>
      {compact && <a class="more-link" href="#/library">All<ChevronRight size={15} /></a>}
    </div>
    <div class={'following-videos' + (compact ? ' resume-list' : ' media-grid') + (settings.compact ? ' dense' : '')}>
      {entries.map(entry => <VideoCard key={entry.target.id} entry={entry} compact={compact}
        category={entry.game && <GameLink row={{ game: entry.game, gameSlug: entry.gameSlug }} />}
        remember={row => { const item = recording(row); if (item) remember(item) }}
        onDownload={onDownload && (row => { const item = recording(row); if (item) onDownload(item, item.title) })} />)}
    </div>
  </section>
}

const LiveShelf = ({ directory, rows, overview, onAlerts, children }: {
  directory: Props['directory'], rows: Channel[], overview: boolean, onAlerts: (row: Channel) => void,
  children?: ComponentChildren,
}) => {
  const { pins, hidden, settings } = useCollection()
  const [sort, setSort] = useState<SortOrder>('')
  const [asList, setList] = useState(false)
  const [filter, setFilter] = useState<Genre>()
  const { languages, setLanguages } = directory
  const available = settings.interests ?? interests
  const genre = available.some(item => item === filter) ? filter : undefined
  const list = ordered(rows.filter(row => !hidden.includes(row.login) && matchesLanguage(row, languages, true)), sort, pins)
  const spotlight = useSpotlight(overview ? list : [])
  const choices = list.filter(row => row.login !== spotlight.current?.login && (!genre || roomInGroup(genre, row)))
  const filtered = !!languages.length || !!genre
  return <>
    {overview && (spotlight.current || children) && <div class={'front-pair' + (spotlight.current && children ? '' : ' solo')}>
      {spotlight.current && <Featured {...spotlight} />}
      {children}
    </div>}
    {(choices.length > 0 || filtered || (!spotlight.current && rows.length > 0)) && <>
      <div class="directory-controls">
        <div class="live-heading">
          <h2 aria-live="polite">{roomHeading(languages, 'Live now')}</h2><span>{choices.length}</span>
        </div>
        <div class="directory-actions">
          <Sort order={sort} choose={setSort} icon />
          <Density asList={asList} choose={setList} />
        </div>
      </div>
      <div class="filters">
        <Genres value={genre} choose={setFilter} available={available} />
        <Language languages={languages} choose={setLanguages} />
      </div>
      {choices.length ? <Channels rows={choices} asList={asList} onAlerts={onAlerts} /> :
        <div class="no-results" role="status">No other live channels.
          {filtered && <button type="button" onClick={() => { setFilter(undefined); setLanguages([]) }}>Reset filters</button>}
        </div>}
    </>}
  </>
}

/** Account listings remain scoped to the active Twitch session, including during paging and permission changes. */
export const Following = (props: Props) => {
  const { tab, directory, remember, onDownload, openStories } = props
  const { following, failed, pending, denied, retry, more, loadingMore, rail, stories } = directory
  const manage = useManage(props)
  const state = useCollection()
  const { hidden, categories, settings } = state
  const overview = tab === 'overview'
  const live = overview || tab === 'live'
  const rows = (following?.channels ?? []).filter(row => !manage.removed.includes(row.login))
  // Twitch can omit live follows from its overview. Only merge confirmed live rows read with this page.
  if (live) {
    const seen = new Set(rows.map(row => row.login))
    for (const row of following?.account.follows ?? []) {
      if (!row.live || seen.has(row.login) || manage.removed.includes(row.login)) continue
      seen.add(row.login)
      rows.push({ ...row, thumbnail: row.thumbnail || previewURL(row.login) })
    }
  }
  const videos = following?.videos
  useLayoutEffect(() => {
    if (videos && !directory.partial && (overview || tab === 'videos')) {
      collection.setResume(videos.filter(entry => entry.continueWatching && entry.target.seconds > 0))
    }
  }, [videos, tab, directory.partial])
  const shown = (entry: LibraryEntry) => !entry.channel || !hidden.includes(entry.channel)
  // A first batch can contain only unfinished videos. Show them in this
  // view without replacing the library's complete list with a partial one.
  const resume = continueWatching(directory.partial && videos?.length
    ? { ...state, resume: videos.filter(entry => entry.continueWatching) } : state).filter(shown)
  const latest = (videos ?? []).filter(entry => shown(entry) && (!entry.continueWatching || !entry.target.seconds))
  const recommended = following?.recommended?.filter(row =>
    !hidden.includes(row.login) && !rows.some(live => live.login === row.login)) ?? []
  const games = [...new Map([...categories, ...following?.games ?? []].map(game => [game.slug, game])).values()]
  const blank = following && !directory.partial && !following.next && (tab === 'games' ? !games.length : tab === 'channels' ? !rows.length :
    tab === 'videos' ? !resume.length && !latest.length : !rows.length &&
    (!overview || (!latest.length && !(settings.resume && resume.length) && !recommended.length)))
  const shelf = { remember, onDownload }
  return <main class="directory following">
    <div class="directory-heading">
      <h1>Following</h1>
      <div class="directory-actions">
        <Customize />
        <a class="feed-button" href="#/following/channels"><Users size={17} />Manage</a>
      </div>
    </div>
    <FollowingTabs tab={tab} />
    {pending && !manage.denied && <Loading label="Loading Following" heading kind={live ? 'streams' : tab === 'channels' ? 'people' : tab} />}
    {following && !manage.denied && <>
      {live && <LiveShelf directory={directory} rows={rows} overview={overview} onAlerts={manage.onAlerts}>
        {overview && settings.resume && !!resume.length ? <Shelf {...shelf} compact title="Continue watching" entries={resume.slice(0, 3)} /> : null}
      </LiveShelf>}
      {overview && stories && openStories && <section class="story-shelf">
        <div class="section-heading">
          <h2>Stories</h2>
          <button type="button" class="more-link" onClick={openStories}>View stories<ChevronRight size={15} /></button>
        </div>
        {stories.image && <button class="story-picture" type="button" aria-label="Open stories" onClick={openStories}>
          <Avatar name="Stories" src={stories.image} size={50} />
        </button>}
      </section>}
      {tab === 'videos' && <Shelf {...shelf} title="Continue watching" entries={resume} />}
      {(overview || tab === 'videos') && <Shelf {...shelf} title="Latest videos" entries={latest} />}
      {overview && !!recommended.length && <Channels rows={recommended} heading="Recommended channels" />}
      {tab === 'games' && !!games.length && <>
        <div class="section-heading"><h2>Followed categories</h2></div>
        <Categories games={games} />
      </>}
      {tab === 'channels' && !!rows.length && <People channels={enrich(rows, rail.following ?? []).map(row => {
        const side = row.name === row.login && rail.following?.find(item => item.login === row.login)
        return side && side.name ? { ...row, name: side.name } : row
      })} manage={manage} />}
      {blank && <div class="following-empty" role="status">
        <Heart size={30} /><h2>{empty[tab]}</h2>
        <a class="primary" href={tab === 'games' ? '#/directory' : '#/directory/all'}>Browse</a>
      </div>}
    </>}
    {failed || manage.denied ? <p class="no-results" role="status">
      {denied || manage.denied ? 'Twitch access declined.' : 'Couldn’t load this list.'}
      <button type="button" onClick={manage.denied ? manage.retry : following ? more : retry}>Retry</button>
    </p> : following?.next && <div class="expand-row">
      <button type="button" onClick={more} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Show more'}</button>
    </div>}
    {manage.controls}
  </main>
}
