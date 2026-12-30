import { useEffect, useState } from 'preact/hooks'
import { Pencil, Play } from 'lucide-preact'
import { compactCount, type Catalog } from './catalog'
import { entryKey, useCollection, type LibraryEntry } from './collection'
import { publicRecordingsPage } from './library'
import { channelHref } from './routes'
import { Avatar, Verified } from './ui'
import { Categories, Channels } from './featured'
import { Language, matchesLanguage, ordered } from './discovery-filters'
import { VideoCard } from './discovery-video'
import { RecordingView } from './recording-shelves'
import { Loading } from './loading'

const tabs = ['Top', 'Live', 'Channels', 'Categories', 'Videos'] as const

// A connected result, local save or history row must never trigger a public recording read by itself.
const useBroadcasts = (data?: Catalog) => {
  const matches = data?.publicMatches
  const [result, setResult] = useState<{ source: typeof matches, items: LibraryEntry[], failed: boolean }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!matches?.length) return
    const controller = new AbortController()
    const { signal } = controller
    setResult(undefined)
    void Promise.allSettled(matches.slice(0, 2).map(async row => {
      const { items } = await publicRecordingsPage({ kind: 'videos', login: row.login }, {}, signal)
      return items.slice(0, 6).map(item => ({
        ...item, channel: row.login, name: row.name, avatar: row.avatar, verified: row.verified,
      }))
    })).then(shelves => {
      if (signal.aborted) return
      setResult({ source: matches, items: shelves.flatMap(shelf => shelf.status === 'fulfilled' ? shelf.value : []),
        failed: shelves.every(shelf => shelf.status === 'rejected') })
    })
    return () => controller.abort()
  }, [matches, attempt])
  const current = result?.source === matches ? result : undefined
  return { entries: current?.items ?? [], pending: !!matches?.length && !current, failed: current?.failed, retry: () => retry(n => n + 1) }
}

/** Public directory results plus recordings from the Library and this tab. Search never starts media. */
export const SearchResults = ({ query, data, retrySearch, edit, pending, partial, remember }: {
  query: string, data?: Catalog, retrySearch: () => void, edit?: () => void, pending: boolean, partial?: boolean,
  remember: (entry: LibraryEntry) => void
}) => {
  const [languages, choose] = useState<string[]>([])
  const [tab, setTab] = useState<typeof tabs[number]>('Top')
  const { settings, pins, hidden, history, saved, resume, dismissed } = useCollection()
  const { entries, pending: loadingVideos, failed, retry } = useBroadcasts(data)
  const show = (name: typeof tab) => tab === 'Top' || tab === name
  // The first tab is an overview. Each of the others lists everything that was found.
  const overview = tab === 'Top'
  const channels = show('Channels') ? data?.channels ?? [] : []
  // The viewer's own matches come first. The directory has already filled in their public details.
  const onAir = [...data?.channels ?? [], ...data?.liveMatches ?? []].filter(row => row.live)
  const live = show('Live') ? ordered(onAir.filter((row, i) => onAir.findIndex(other => other.login === row.login) === i &&
    !hidden.includes(row.login) && matchesLanguage(row, languages)), '', pins) : []
  const games = show('Categories') ? (data?.games ?? []).slice(0, overview ? 12 : undefined) : []
  const term = query.trim().toLowerCase().replace(/^@/, '')
  const matching = (rows: LibraryEntry[]) => rows.filter(({ target, title, channel, name, game }) =>
    target.kind === 'video' && [title, channel, name, game].some(text => text?.toLowerCase().includes(term)))
  const own = matching([...history, ...saved, ...resume.filter(entry => !dismissed.includes(entryKey(entry.target)))])
  const found = matching(entries)
  // In the overview at most two of the viewer's own come before what was found.
  const videos = [...new Map((show('Videos') ? [...overview ? own.slice(0, 2) : own, ...found, ...own] : [])
    .map(row => [row.target.id, row])).values()]
  const cards = (entries: LibraryEntry[]) => <div class={'media-grid' + (settings.compact ? ' dense' : '')}>
    {entries.map(entry => <VideoCard key={entry.target.id} entry={entry} remember={remember} />)}
  </div>
  const empty = !channels.length && !live.length && !games.length && !videos.length
  return <>
    <div class="directory-heading">
      <h1>Results for “{query}”</h1>
      {edit && <button type="button" class="feed-button" onClick={edit}><Pencil size={16} />Edit search</button>}
    </div>
    <div class="filters">
      <nav class="directory-tabs" aria-label="Search results">
        {tabs.map(name => <button type="button" key={name} aria-pressed={name === tab} onClick={() => setTab(name)}>{name}</button>)}
      </nav>
      <Language languages={languages} choose={choose} />
    </div>
    {data?.limited && <div class="limited-search" role="status"><span>Limited results</span>
      <button type="button" onClick={retrySearch}>Retry search</button>
    </div>}
    {pending ? <Loading kind="streams" label="Loading channels" heading /> : data && <>
      {!!channels.length && <>
        <div class="section-heading"><h2>Channels</h2></div>
        <div class={'channel-matches' + (overview ? '' : ' all')}>
          {channels.map(row => <div class="channel-result" key={row.login}>
            <a class="channel-match" href={'#/channel/' + row.login}>
              <Avatar name={row.name} src={row.avatar} size={55} />
              <span><strong data-channel={row.login}>{row.name}{row.verified && <Verified />}</strong>
                <small>{row.live ? row.viewers && !settings.hideCounts ? compactCount(row.viewers) + ' watching' : 'Live' : 'View channel'}</small>
              </span>
            </a>
            <a class="icon-button" href={channelHref(row.login)} aria-label={'Watch ' + row.name} title="Open stream"><Play size={16} /></a>
          </div>)}
        </div>
      </>}
      {!!live.length && <Channels rows={live} heading="Live" shelf={overview} />}
      {!!games.length && <><div class="section-heading"><h2>Categories</h2></div><Categories games={games} /></>}
      {!!videos.length && <>
        <div class="section-heading"><h2>Videos</h2></div>
        {tab === 'Videos' ? <RecordingView page="searchVideosView" key={query} entries={videos} cards={cards} /> : cards(videos.slice(0, 4))}
      </>}
      {show('Videos') && loadingVideos && !videos.length ? <p role="status" class="no-results">Loading videos…</p>
        : tab === 'Videos' && failed && !videos.length ? <p role="status" class="no-results">Couldn’t load videos. <button type="button" onClick={retry}>Retry</button></p>
        : empty && partial ? <Loading kind="streams" label="Loading results" />
        : empty && <p role="status" class="no-results">No matches here.
          {languages.length && tab === 'Live' ? <button type="button" onClick={() => choose([])}>Any language</button>
            : edit && <button type="button" onClick={edit}>Change search</button>}
        </p>}
    </>}
  </>
}
