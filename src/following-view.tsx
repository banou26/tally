import { ChevronLeft, ChevronRight, Download, EllipsisVertical, Heart, Play, Search, Video } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { useDirectory } from './directory'
import type { FollowedVideo } from './following'
import type { Channel, FollowingTab, Recording } from './twitch'
import { followingTabs } from './twitch'
import { Categories, Channels, GameLink } from './featured'
import { Avatar, CopyLink, Menu, Verified } from './ui'
import { channelHref, route, shareLink } from './routes'
import { Loading } from './loading'
import './following.css'

type Props = {
  tab: FollowingTab
  directory: ReturnType<typeof useDirectory>
  remember: (video: Recording) => void
  onDownload?: (video: Recording, title?: string) => void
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

const Shortcuts = ({ channels }: { channels: Channel[] }) => {
  const list = useRef<HTMLDivElement>(null)
  const [back, setBack] = useState(false)
  const [forward, setForward] = useState(false)
  const update = () => {
    const node = list.current!
    setBack(node.scrollLeft > 1)
    setForward(node.scrollLeft + node.clientWidth < node.scrollWidth - 1)
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(update)
    observer.observe(list.current!)
    update()
    return () => observer.disconnect()
  }, [channels.length])
  const shift = (direction: number) => {
    const node = list.current!
    node.scrollBy({ left: direction * node.clientWidth * .85, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }
  return <nav class="quick-follows" aria-label="Live shortcuts">
    <div ref={list} onScroll={update}>
      {channels.slice(0, 12).map(channel => <a key={channel.login} href={channelHref(channel.login)} title={channel.name}>
        <Avatar name={channel.name} src={channel.avatar} size={64} color={channel.color} />
        <strong>{channel.name}</strong>
      </a>)}
    </div>
    {back && <button class="icon-button prev" onClick={() => shift(-1)} aria-label="Previous live shortcuts"><ChevronLeft /></button>}
    {forward && <button class="icon-button next" onClick={() => shift(1)} aria-label="More live shortcuts"><ChevronRight /></button>}
  </nav>
}

const People = ({ channels }: { channels: Channel[] }) => {
  const [filter, setFilter] = useState('')
  const term = filter.trim().toLowerCase()
  const matches = channels.filter(c => c.login.includes(term) || c.name.toLowerCase().includes(term))
  return <>
    <div class="people-toolbar"><h2>Followed channels</h2>
      <label><Search size={17} />
        <input type="search" aria-label="Filter followed channels" placeholder="Find a channel" value={filter}
          onInput={event => setFilter(event.currentTarget.value)} />
      </label>
    </div>
    {!matches.length && <p class="no-results">No matching channels.</p>}
    <div class="following-people">{matches.map(channel =>
      <div class="person-card" key={channel.login}>
        <a class="person" href={channelHref(channel.login)}>
          <Avatar name={channel.name} src={channel.avatar} size={50} />
          <strong>{channel.name}{channel.verified && <Verified />}</strong>
        </a>
        <div class="person-links">
          {channel.live && <span class="live-label">LIVE</span>}
          <CopyLink href={shareLink({ kind: 'live', id: channel.login })} />
        </div>
      </div>)}</div>
  </>
}

const VideoCard = ({ entry, remember, onDownload }: { entry: FollowedVideo, remember: Props['remember'], onDownload?: Props['onDownload'] }) => {
  const [failed, setFailed] = useState(false)
  const { target, thumbnail, progress, title, duration, name, avatar, views, date, channel } = entry
  const start = { ...target, seconds: 0 }
  const owner = <><Avatar name={name || title} src={avatar} /><span>{name || channel}{entry.verified && <Verified />}</span></>
  return <div class="following-video">
    <a class="tile" href={route(target)} onClick={() => remember(entry)}
      aria-label={(progress ? 'Resume ' : 'Play ') + title}>
      <div class="preview">
        <Video aria-hidden="true" size={28} />
        {thumbnail && !failed && <img alt="" loading="lazy" referrerPolicy="no-referrer" src={thumbnail} onError={() => setFailed(true)} />}
        {duration && <span class="video-length">{duration}</span>}
        {views && <span class="view-count">{views}</span>}
        {date && <span class="video-date">{date}</span>}
        {progress && <div role="progressbar" aria-label="Watched" aria-valuenow={progress} aria-valuemin={0}
          aria-valuemax={100} style={{ '--watched': progress + '%' }} />}
      </div>
      <div class="card-line">
        <div class="card-copy"><strong title={title}>{title}</strong></div>
      </div>
    </a>
    {channel ? <a class="video-owner" href={channelHref(channel)}>{owner}</a> : <span class="video-owner">{owner}</span>}
    <div class="card-meta">
      <GameLink row={{ game: entry.game, gameSlug: entry.gameSlug }} />
    </div>
    <Menu name={'Options for ' + title} icon={<EllipsisVertical size={18} />} className="card-more">
      {target.seconds > 0 && <a href={route(start)} onClick={() => remember({ ...entry, target: start })}>
        <Play size={16} />Start from beginning
      </a>}
      {channel && <a href={channelHref(channel)}><Video size={16} />View channel</a>}
      {onDownload && <button type="button" onClick={() => onDownload(entry, entry.title)}><Download size={16} />Download</button>}
      <CopyLink href={shareLink(start)} label="Copy Tally link" />
    </Menu>
  </div>
}

const Shelf = ({ title, videos, remember, onDownload }: { title: string, videos: FollowedVideo[], remember: Props['remember'], onDownload?: Props['onDownload'] }) =>
  videos.length > 0 && <section class="channel-section"><h2>{title}</h2>
    <div class="following-videos">{videos.map(item => <VideoCard key={item.target.id} entry={item} remember={remember} onDownload={onDownload} />)}</div>
  </section>

const empty: Record<FollowingTab, string> = {
  overview: 'No updates from followed channels.', live: 'No followed channels are live.',
  games: 'No followed categories.', channels: 'No followed channels.', videos: 'No videos from followed channels.',
}

/** Account lists never borrow public recommendations as a substitute for an empty follow list. */
export const Following = ({ tab, directory, remember, onDownload }: Props) => {
  const { following, failed, pending, denied, retry, more, loadingMore } = directory
  const live = tab === 'overview' || tab === 'live'
  const rows = following?.channels ?? []
  const shortcuts = directory.rail.following?.filter(channel => channel.live) ?? []
  const videos = following?.videos ?? []
  const blank = following && !rows.length && !videos.length && !following.games.length && !following.recommended?.length && !following.next
  return <main class="directory following">
    <h1>Following</h1>
    {shortcuts.length > 0 && <Shortcuts channels={shortcuts} />}
    <FollowingTabs tab={tab} />
    {pending && <Loading label="Loading Following" heading kind={live ? 'streams' : tab === 'channels' ? 'people' : tab} />}
    {live && !!rows.length && <Channels rows={rows} heading="Live channels" />}
    {!!following?.recommended?.length && <Channels rows={following.recommended} heading="Recommended channels" />}
    {(tab === 'overview' || tab === 'videos') && <>
      <Shelf title="Continue Watching" videos={videos.filter(v => v.continueWatching)} remember={remember} onDownload={onDownload} />
      <Shelf title="Latest videos" videos={videos.filter(v => !v.continueWatching)} remember={remember} onDownload={onDownload} />
    </>}
    {tab === 'games' && following && !blank && <><h2>Followed categories</h2><Categories games={following.games} /></>}
    {tab === 'channels' && !!rows.length && <People channels={rows.map(row => {
      const live = shortcuts.find(item => item.login === row.login)
      return live && row.verified && !live.verified ? { ...live, verified: true } : live ?? row
    })} />}
    {blank && <div class="following-empty" role="status">
      <Heart size={30} /><h2>{empty[tab]}</h2>
      <a class="primary" href={tab === 'games' ? '#/directory' : '#/directory/all'}>Browse</a>
    </div>}
    {failed ? <p class="no-results" role="status">{denied ? 'Twitch access declined.' : 'Couldn’t load this list.'}
      <button onClick={following ? more : retry}>Retry</button>
    </p> : following?.next && <div class="expand-row">
      <button type="button" onClick={more} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Show more'}</button>
    </div>}
  </main>
}
