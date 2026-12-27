import { useEffect, useState } from 'preact/hooks'
import { Bookmark, History, Trash2, Users } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { refusal, retryAccess, type Session } from './auth'
import { collection, continueWatching, entryKey, useCollection, type LibraryEntry } from './collection'
import { readResume } from './directory'
import { VideoCard } from './discovery-video'
import { OptionSwitch } from './feed-settings'
import { Loading } from './loading'
import { RecordingView } from './recording-shelves'
import { libraryTabs, type LibraryTab } from './sections'
import { Sheet } from './sheet'

type Props = {
  tab: LibraryTab, session?: Session, expire: () => void, revoke: () => void, restoring: boolean,
  remember: (entry: LibraryEntry) => void, onDownload: (entry: LibraryEntry) => void, moments: ComponentChildren
}
const empty = {
  continue: 'No unfinished recordings', clips: 'No saved clips', later: 'No bookmarks yet', history: 'No recent plays',
}

/** Continue also uses the connected viewer's own progress on Twitch. Everything else is what they saved in Tally. */
export const SavedLibrary = ({ tab, session, expire, revoke, restoring, remember, onDownload, moments }: Props) => {
  const state = useCollection()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [clearing, setClearing] = useState(false)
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
        setError(refusal())
      } else setError('Couldn’t refresh Continue watching.')
    }).finally(() => { if (!signal.aborted) setPending(false) })
    return () => controller.abort()
  }, [session, tab, restoring, retry])
  const list = tab === 'continue' ? continueWatching(state) : tab === 'history' ? state.history :
    state.saved.filter(entry => (tab === 'clips') === (entry.target.kind === 'clip'))
  const cards = (items: LibraryEntry[]) => <div class={'media-grid' + (state.settings.compact ? ' dense' : '')}>
    {items.map(entry => {
      const key = entryKey(entry.target)
      return <VideoCard key={key} entry={entry} remember={remember}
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
      {error && <p role="status">{error} <button onClick={() => {
        retryAccess(session, 'storage')
        setRetry(n => n + 1)
      }}>Retry</button></p>}
      {tab === 'history' && <div class="history-options">
        <OptionSwitch label="Save watch history" checked={state.keepHistory} toggle={collection.toggleKeepHistory} />
        {!!list.length && <button type="button" class="feed-button" onClick={() => setClearing(true)}><Trash2 size={16} />Clear history</button>}
      </div>}
      {clearing && <Sheet title="Clear history?" close={() => setClearing(false)}>
        <p>The places Tally kept in recordings go too.</p>
        <div class="confirm-unfollow">
          <button type="button" onClick={() => setClearing(false)}>Cancel</button>
          <button type="button" onClick={() => { collection.clearHistory(); setClearing(false) }}>Clear history</button>
        </div>
      </Sheet>}
      {!!channels.length && <>
        <div class="section-heading"><h2>Saved channels</h2></div>
        {cards(channels)}
        {!!videos.length && <div class="section-heading"><h2>Recordings</h2></div>}
      </>}
      {videos.length ? (tab === 'continue' || tab === 'later'
        ? <RecordingView key={tab} page={tab === 'continue' ? 'continueView' : 'watchLaterView'} entries={videos} cards={cards} /> : cards(videos)) : !channels.length && (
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
