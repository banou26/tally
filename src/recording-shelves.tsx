import type { ComponentChildren } from 'preact'
import { useRef, useState } from 'preact/hooks'
import { ArrowDownWideNarrow, CalendarDays, ChevronDown, ChevronRight, History, LayoutGrid, ListTree, X } from 'lucide-preact'
import { collection, useCollection, type LibraryEntry } from './collection'
import { FilterField } from './discovery-filters'
import { VideoCard } from './discovery-video'
import { GameLink } from './featured'
import { recordingDays } from './recording-timeline'
import type { Recording } from './twitch'
import './recording-shelves.css'

type VideoRow = LibraryEntry & { gameSlug?: string }
type ShelfActions = {
  remember: (video: Recording) => void
  onDownload?: (video: Recording, title?: string) => void
}

const recording = (entry: LibraryEntry): Recording | undefined => entry.target.kind === 'live' ? undefined :
  { ...entry, target: entry.target, duration: entry.duration ?? '' }

export const Shelf = ({ title, entries, compact, remember, onDownload, day, estimated, action }: {
  title: string, entries: VideoRow[], compact?: boolean, day?: string, estimated?: boolean, action?: ComponentChildren,
} & ShelfActions) => {
  const { settings } = useCollection()
  if (!entries.length) return null
  return <section class={compact ? 'resume-panel' : 'recording-shelf'} data-day={day}>
    <div class="section-heading">
      <h2>{title}</h2>
      {estimated && <small>Estimated</small>}
      {action}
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

/** Keep Twitch's order and shelves for Grid. Timeline groups only the selected
 * account's loaded recordings and carries local progress into the same cards. */
export const RecordingShelves = ({ resume, latest, videos, ...actions }: ShelfActions & {
  resume: LibraryEntry[], latest: VideoRow[], videos: VideoRow[],
}) => {
  const { settings: { timeline, resume: expanded } } = useCollection()
  const [now] = useState(Date.now)
  const [query, setQuery] = useState('')
  const [oldest, setOldest] = useState(false)
  const [dates, setDates] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const invalid = !!from && !!to && from > to
  const clearDates = () => { setFrom(''); setTo('') }
  const resumeControl = useRef<HTMLButtonElement>(null)
  const toggleResume = () => {
    collection.configure({ resume: !expanded })
    requestAnimationFrame(() => resumeControl.current?.focus({ preventScroll: true }))
  }
  const groups = () => {
    const local = new Map(resume.map(entry => [entry.target.id, entry]))
    const unique = new Map(videos.map(entry => [entry.target.id, entry]))
    return recordingDays([...unique.values()].map(entry => {
      const saved = local.get(entry.target.id)
      return saved ? { ...entry, target: saved.target, progress: saved.progress } : entry
    }), now, { query, oldest, from, to })
  }
  const days = timeline && !invalid ? groups() : []
  const filtering = timeline && !!(query.trim() || from || to)
  return <>
    <div class="recording-toolbar">
      <div class="recording-view" role="group" aria-label="Recording view">
        <button type="button" aria-pressed={!timeline} aria-label="Grid view" onClick={() => collection.configure({ timeline: false })}>
          <LayoutGrid size={16} />Grid</button>
        <button type="button" aria-pressed={timeline} aria-label="Timeline view" onClick={() => collection.configure({ timeline: true })}>
          <ListTree size={16} />Timeline</button>
      </div>
      {timeline && <>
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
    {timeline && dates && <div class="recording-dates">
      <label>From<input type="date" value={from} onInput={event => setFrom(event.currentTarget.value)} /></label>
      <label>To<input type="date" value={to} onInput={event => setTo(event.currentTarget.value)} /></label>
      <button type="button" class="feed-button" onClick={clearDates}>Clear dates</button>
    </div>}
    {!!resume.length && !filtering && (expanded
      ? <Shelf title="Continue watching" entries={resume} {...actions} action={
        <button type="button" ref={resumeControl} class="icon-button" title="Hide Continue watching" aria-label="Hide Continue watching"
          aria-expanded="true" onClick={toggleResume}><X size={18} /></button>} />
      : <button type="button" ref={resumeControl} class="more-link resume-open" aria-expanded="false"
        onClick={toggleResume}><History size={16} />Show Continue watching</button>)}
    {!timeline ? <Shelf title="Latest videos" entries={latest} {...actions} /> :
      invalid ? <p role="alert">Choose an end date on or after the start date.</p> :
        days.length ? days.map(group => <Shelf {...actions} key={group.day} day={group.day || 'unknown'}
          title={group.label} estimated={group.estimated} entries={group.entries} />) :
          filtering && <div class="no-results"><p role="status">No matching recordings.</p>
            <button type="button" onClick={() => { setQuery(''); clearDates() }}>Clear filters</button></div>}
  </>
}
