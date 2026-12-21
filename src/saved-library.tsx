import { useEffect, useState } from 'preact/hooks'
import { Bookmark, History, Users } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import type { Session } from './auth'
import { collection, continueWatching, entryKey, useCollection, type LibraryEntry } from './collection'
import { readResume } from './directory'
import { VideoCard } from './discovery-video'
import { Loading } from './loading'
import { RecordingView } from './recording-shelves'
import { libraryTabs, type LibraryTab } from './sections'

type Props = {
  tab: LibraryTab, session?: Session, expire: () => void, revoke: () => void, restoring: boolean,
  remember: (entry: LibraryEntry) => void, onDownload: (entry: LibraryEntry) => void, moments: ComponentChildren
}
const empty = {
  continue: 'No unfinished recordings', clips: 'No saved clips', later: 'No bookmarks yet', history: 'No recent plays',
}

/** Watch later and History are local. Continue also uses the connected viewer's own progress on request. */
export const SavedLibrary = ({ tab, session, expire, revoke, restoring, remember, onDownload, moments }: Props) => {
  const state = useCollection()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    setError('')
    setPending(false)
    if (!session || tab !== 'continue' || restoring) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, session.signal])
    setPending(true)
    void readResume(session, signal).then(rows => {
      if (!signal.aborted) collection.setResume(rows)
    }, reason => {
      if (signal.aborted) return
      if (reason?.status === 401) return expire()
      if (reason?.status === 403) {
        revoke()
        setError('Twitch access declined.')
      } else setError('Couldn’t refresh Continue watching.')
    }).finally(() => { if (!signal.aborted) setPending(false) })
    return () => controller.abort()
  }, [session, tab, restoring, retry])
  const resume = continueWatching(state)
  const list = tab === 'continue' ? resume : tab === 'history' ? state.history :
    state.saved.filter(entry => (tab === 'clips') === (entry.target.kind === 'clip'))
  const cards = (items: LibraryEntry[]) => <div class={'media-grid' + (state.settings.compact ? ' dense' : '')}>
    {items.map(entry => {
      const key = entryKey(entry.target)
      const current = tab === 'later' ? resume.find(item => entryKey(item.target) === key) : undefined
      return <VideoCard key={key} entry={current ?? entry} remember={remember}
        onDownload={entry.target.kind !== 'live' ? onDownload : undefined}
        onRemove={tab === 'continue' ? () => collection.dismiss(entry.target) : tab === 'history' ? () => collection.removeHistory(key) : undefined}
        removeLabel={tab === 'continue' ? 'Remove from Continue watching' : 'Remove from history'} />
    })}
  </div>
  const channels = tab === 'later' ? list.filter(row => row.target.kind === 'live') : []
  const videos = channels.length ? list.filter(row => row.target.kind !== 'live') : list
  return <main class="directory saved-library">
    <div class="directory-heading">
      <h1>Library</h1><a class="feed-button" href="#/following/channels"><Users size={17} />My channels</a>
    </div>
    <nav class="tab-strip" aria-label="Library sections">
      {Object.entries(libraryTabs).map(([key, title]) =>
        <a key={key} href={'#/library' + (key === 'continue' ? '' : '/' + key)} aria-current={key === tab ? 'page' : undefined}>
          {title}
        </a>)}
    </nav>
    {tab === 'moments' ? moments : <>
      {error && <p role="status">{error} <button onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
      {!!channels.length && <>
        <div class="section-heading"><h2>Saved channels</h2></div>
        {cards(channels)}
        {!!videos.length && <div class="section-heading"><h2>Recordings</h2></div>}
      </>}
      {videos.length ? (tab === 'continue' || tab === 'later'
        ? <RecordingView key={tab} entries={videos} cards={cards} /> : cards(videos)) : !channels.length && (
        (restoring || pending) && tab === 'continue' ? <Loading kind="library" label="Loading Continue watching" /> :
          <div class="library-empty">
            {tab === 'history' ? <History size={30} /> : <Bookmark size={30} />}
            <h2>{empty[tab]}</h2>
            <a class="primary" href="#/directory">Browse</a>
          </div>
      )}
    </>}
  </main>
}
