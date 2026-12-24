import { CalendarDays, Moon, Play, RefreshCw, Video } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { atLastPlace, useCollection } from './collection'
import { publicRecordingsPage, type LibraryCard } from './library'
import { FeaturedPreview } from './player/preview'
import { RaidCard, type Raid } from './raid'
import { route } from './routes'
import './offline.css'

/** One public list supplies the offline feature and the initial archive shelf.
 * A signed-in viewer's personal list still requires an explicit action. */
export const useOfflineBroadcasts = (login?: string) => {
  const [result, setResult] = useState<{ login: string, page: Awaited<ReturnType<typeof publicRecordingsPage>> }>()
  useEffect(() => {
    setResult(undefined)
    if (!login) return
    const stop = new AbortController()
    void publicRecordingsPage({ kind: 'videos', login }, {}, stop.signal).then(page => {
      if (!stop.signal.aborted) setResult({ login, page })
    }, () => {})
    return () => stop.abort()
  }, [login])
  return result?.login === login ? result?.page : undefined
}

type Props = {
  login: string
  name: string
  banner?: string
  fallback?: string
  latest?: LibraryCard
  remember: (item: LibraryCard) => void
  retry?: () => void
  raid?: Raid
}
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

/** Channel art, a real link to the most recent recording and a user-initiated live retry. */
export const OfflineHero = ({ login, name, banner, fallback, latest: newest, remember, retry, raid }: Props) => {
  const state = useCollection()
  const latest = newest && atLastPlace(newest, state)
  const [broken, setBroken] = useState<string[]>([])
  const art = [banner, fallback].find(src => src && !broken.includes(src))
  const published = latest?.date && Number.isFinite(Date.parse(latest.date)) ? date.format(Date.parse(latest.date)) : ''
  return <section class="offline-hero" aria-label={name + ' offline'}>
    {art && <img class="offline-banner" alt="" src={art} referrerPolicy="no-referrer"
      onError={() => setBroken(old => [...old, art])} />}
    {raid && <RaidCard raid={raid} />}
    <div class="offline-feature" data-recording={!!latest || undefined}>
      <div class="offline-copy">
        <span class="offline-label" role="status"><Moon size={14} />Channel is offline</span>
        {latest && <span class="offline-kicker">Latest broadcast</span>}
        <h2>{latest?.title || name}</h2>
        {latest && <p>{[latest.game, published].filter(Boolean).join(' · ')}</p>}
        <div class="offline-links">
          <a href={'#/channel/' + login + '/schedule'}><CalendarDays size={16} />Schedule</a>
          {retry && <button type="button" onClick={retry} title="Check live status" aria-label="Retry">
            <RefreshCw size={15} />Retry live
          </button>}
        </div>
      </div>
      {latest && <div class="media-art">
        <a class="offline-preview preview" href={route(latest.target)} aria-label={'Watch ' + (latest.title || 'latest broadcast')}
          onClick={() => remember(latest)}>
          {latest.thumbnail && !broken.includes(latest.thumbnail)
            ? <img src={latest.thumbnail} alt="" referrerPolicy="no-referrer"
              onError={() => setBroken(old => [...old, latest.thumbnail])} />
            : <Video size={38} />}
          <span class="offline-play"><Play size={17} fill="currentColor" />Watch replay</span>
          {latest.duration && <span class="video-length">{latest.duration}</span>}
        </a>
        {latest.target.kind === 'video' && <FeaturedPreview target={latest.target} />}
      </div>}
    </div>
  </section>
}
