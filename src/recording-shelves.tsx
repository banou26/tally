import type { ComponentChildren } from 'preact'
import { useRef, useState } from 'preact/hooks'
import { ArrowDownWideNarrow, CalendarDays, ChevronDown, ChevronRight, History, LayoutGrid, ListTree, X } from 'lucide-preact'
import { collection, recordingLayout, useCollection, type LibraryEntry, type RecordingPage } from './collection'
import { FilterField } from './discovery-filters'
import { VideoCard } from './discovery-video'
import { GameLink } from './featured'
import { RecordingCalendar } from './recording-calendar'
import { recordingDays } from './recording-timeline'
import type { VideoSort } from './library'
import type { Recording } from './twitch'
import './recording-shelves.css'

type VideoRow = LibraryEntry & { gameSlug?: string }
type ShelfActions = {
  remember: (video: Recording) => void
  onDownload?: (video: Recording, title?: string) => void
}

const recording = (entry: LibraryEntry): Recording | undefined => entry.target.kind === 'live' ? undefined :
  { ...entry, target: entry.target, duration: entry.duration ?? '' }

/** Twitch can limit the source list to popular videos. In a dated view this
 * is a removable filter because the local date order takes precedence. */
export const VideoOrder = ({ page, value, change }: {
  page: RecordingPage, value: VideoSort, change: (order: VideoSort) => void,
}) => {
  const { settings } = useCollection()
  if (recordingLayout(settings, page) !== 'grid') return value === 'VIEWS' ? <button type="button" class="view-filter"
    aria-label="Clear Most viewed" onClick={() => change('TIME')}>Most viewed<X size={14} /></button> : null
  return <select aria-label="Sort videos" value={value} onChange={e => change(e.currentTarget.value as VideoSort)}>
    <option value="TIME">Recent</option><option value="VIEWS">Most viewed</option>
  </select>
}

const startTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', numberingSystem: 'latn' })

const Cards = ({ entries, compact, timed, remember, onDownload }: ShelfActions & {
  entries: VideoRow[], compact?: boolean, timed?: boolean,
}) => {
  const { settings } = useCollection()
  const card = (entry: VideoRow) => <VideoCard key={entry.target.id} entry={entry} compact={compact} hideDate={timed}
    category={entry.game && <GameLink row={{ game: entry.game, gameSlug: entry.gameSlug }} />}
    remember={row => { const item = recording(row); if (item) remember(item) }}
    onDownload={onDownload && (row => { const item = recording(row); if (item) onDownload(item, item.title) })} />
  if (timed) return <ol class="broadcasts as-list">
    {entries.map(entry => <li key={entry.target.id}>
      {entry.date && <time class="broadcast-time" dateTime={entry.date}>{startTime.format(new Date(entry.date))}</time>}
      {card(entry)}
    </li>)}
  </ol>
  return <div class={'following-videos' + (compact ? ' resume-list' : ' media-grid') + (settings.compact ? ' dense' : '')}>
    {entries.map(card)}
  </div>
}

/** This page has its own timeline, independent of the viewer's choice for other shelves. */
export const BroadcastTimeline = ({ entries, ...actions }: ShelfActions & { entries: VideoRow[] }) =>
  <RecordingView entries={entries} page="followingTimelineView" cards={rows => <Cards entries={rows} timed {...actions} />} />

/** Following shelves keep their own resume actions in all layouts. */
export const Shelf = ({ title, entries, compact, action, ...actions }: {
  title: string, entries: VideoRow[], compact?: boolean, action?: ComponentChildren,
} & ShelfActions) => {
  if (!entries.length) return null
  return <section class={compact ? 'resume-panel' : 'recording-shelf'}>
    <div class="section-heading">
      <h2>{title}</h2>
      {action}
      {compact && <a class="more-link" href="#/library">All<ChevronRight size={15} /></a>}
    </div>
    <Cards entries={entries} compact={compact} {...actions} />
  </section>
}

/** All layouts keep the same card actions. Only the layout is persisted. */
export const RecordingView = <T extends LibraryEntry,>({ entries, cards, grid, children, page }: {
  entries: T[], cards: (rows: T[]) => ComponentChildren, grid?: ComponentChildren, children?: ComponentChildren,
  page: RecordingPage,
}) => {
  const { settings } = useCollection()
  const view = recordingLayout(settings, page)
  const dated = view !== 'grid'
  const change = (layout: typeof view) => collection.configure({ [page]: layout })
  const [now] = useState(Date.now)
  const [query, setQuery] = useState('')
  const [oldest, setOldest] = useState(false)
  const [dates, setDates] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const invalid = !!from && !!to && from > to
  const clearDates = () => { setFrom(''); setTo('') }
  const days = dated && !invalid ? recordingDays(entries, now, { query, oldest, from, to }) : []
  const filtering = dated && !!(query.trim() || from || to)
  return <>
    <div class="recording-toolbar">
      <div class="recording-view" role="group" aria-label="Recording view">
        {page !== 'followingTimelineView' && <button type="button" aria-pressed={view === 'grid'} aria-label="Grid view" onClick={() => change('grid')}>
          <LayoutGrid size={16} />Grid</button>}
        <button type="button" aria-pressed={view === 'timeline'} aria-label="Timeline view" onClick={() => change('timeline')}>
          <ListTree size={16} />Timeline</button>
        <button type="button" aria-pressed={view === 'calendar'} aria-label="Calendar view" onClick={() => change('calendar')}>
          <CalendarDays size={16} />Calendar</button>
      </div>
      {dated && <>
        <FilterField name="Search recordings" placeholder="Search videos" term={query} change={setQuery} />
        <label class="sorting">
          <ArrowDownWideNarrow size={16} />{oldest ? 'Oldest' : 'Newest'}<ChevronDown size={15} />
          <select aria-label="Sort recordings" value={oldest ? 'oldest' : 'newest'} onChange={event => setOldest(event.currentTarget.value === 'oldest')}>
            <option value="newest">Newest</option><option value="oldest">Oldest</option>
          </select>
        </label>
        <button type="button" class="feed-button" aria-expanded={dates} aria-label="Date range" onClick={() => setDates(!dates)}>
          <CalendarDays size={16} />{(from || to) && !dates ? 'Dates selected' : 'Date range'}
        </button>
      </>}
    </div>
    {dated && dates && <div class="recording-dates">
      <label>From<input type="date" value={from} onInput={event => setFrom(event.currentTarget.value)} /></label>
      <label>To<input type="date" value={to} onInput={event => setTo(event.currentTarget.value)} /></label>
      <button type="button" class="feed-button" onClick={clearDates}>Clear dates</button>
    </div>}
    {!filtering && children}
    {!dated ? grid ?? cards(entries) :
      invalid ? <p role="alert">Choose an end date on or after the start date.</p> :
        view === 'calendar' && days.length ? <RecordingCalendar days={days} cards={cards} /> :
        days.length ? days.map(group => <section class="recording-shelf" key={group.day} data-day={group.day || 'unknown'}>
          <div class="section-heading"><h2><bdi>{group.label}</bdi></h2></div>
          {cards(group.entries)}
        </section>) :
          filtering && <div class="no-results"><p role="status">No matching recordings.</p>
            <button type="button" onClick={() => { setQuery(''); clearDates() }}>Clear filters</button></div>}
  </>
}

/** Preserve Twitch's shelves in Grid. Combine duplicates by video ID in
 * dated views, keeping publication metadata. */
export const RecordingShelves = ({ resume, latest, videos, ...actions }: ShelfActions & {
  resume: LibraryEntry[], latest: VideoRow[], videos: VideoRow[],
}) => {
  const { settings: { resume: expanded } } = useCollection()
  const resumeControl = useRef<HTMLButtonElement>(null)
  const toggleResume = () => {
    collection.configure({ resume: !expanded })
    requestAnimationFrame(() => resumeControl.current?.focus({ preventScroll: true }))
  }
  const entries = [...new Map(videos.map(entry => [entry.target.id, entry])).values()]
  return <RecordingView page="followingVideosView" entries={entries} cards={rows => <Cards entries={rows} {...actions} />}
    grid={<Shelf title="Latest videos" entries={latest} {...actions} />}>
    {!!resume.length && (expanded
      ? <Shelf title="Continue watching" entries={resume.slice(0, 8)} {...actions} action={<div class="directory-actions">
        {resume.length > 8 && <a class="more-link" href="#/library">All<ChevronRight size={15} /></a>}
        <button type="button" ref={resumeControl} class="icon-button" title="Hide Continue watching" aria-label="Hide Continue watching"
          aria-expanded="true" onClick={toggleResume}><X size={18} /></button>
      </div>} />
      : <button type="button" ref={resumeControl} class="more-link resume-open" aria-expanded="false"
        onClick={toggleResume}><History size={16} />Show Continue watching</button>)}
  </RecordingView>
}
