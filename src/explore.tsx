import { useState } from 'preact/hooks'
import { ArrowDownWideNarrow, Search } from 'lucide-preact'
import type { View, useDirectory } from './directory'
import { searchLink } from './directory'
import { compactCount } from './catalog'
import { Categories, Channels, Featured, usePreviewFallback } from './featured'
import { Genres, inGroup, type Genre } from './genres'

type Props = { view: View, directory: ReturnType<typeof useDirectory>, connected: boolean, preview: boolean }
const viewers = (v: string) => {
  const n = Number.parseFloat(v)
  return Number.isFinite(n) ? n * (/M\b/i.test(v) ? 1e6 : /K\b/i.test(v) ? 1e3 : 1) : 0
}

const Sort = ({ onChange }: { onChange: (value: string) => void }) =>
  <label class="sorting"><ArrowDownWideNarrow size={17} />Sort by
    <select aria-label="Sort by" onChange={e => onChange(e.currentTarget.value)}>
      <option value="">Recommended</option>
      <option value="high">Viewers (high to low)</option>
      <option value="low">Viewers (low to high)</option>
      <option value="name">Name (A to Z)</option>
    </select>
  </label>

/** Public categories and the connected viewer's own lists use the same cards and keyboard links. */
export const Explore = ({ view, directory, connected, preview }: Props) => {
  const { data, retry, failed, pending } = directory
  const [sort, setSort] = useState('')
  const [term, setTerm] = useState('')
  const [genre, setGenre] = useState<Genre>()
  const [tab, setTab] = useState<'all' | 'categories' | 'channels'>('all')
  const fallback = usePreviewFallback(!!failed && !connected && view.kind === 'home')
  const ordered = <T extends { viewers: string, name: string }>(rows: T[]) => {
    if (!sort) return rows
    return rows.toSorted((a, b) => sort === 'name' ? a.name.localeCompare(b.name)
      : (viewers(b.viewers) - viewers(a.viewers)) * (sort === 'high' ? 1 : -1))
  }
  const match = (str: string) => str.toLowerCase().includes(term.trim().toLowerCase())
  const rows = ordered((data?.channels ?? []).filter(row => match([row.name, row.login, row.title, row.game, ...row.tags ?? []].join(' ')) &&
    (!genre || inGroup(genre, { slug: row.gameSlug || '', tags: row.tags ?? [] }))))
  const games = ordered((data?.games ?? []).filter(game => match([game.name, ...game.tags].join(' ')) && (!genre || inGroup(genre, game))))
  const loading = pending && !data
  const empty = <p class="no-results">No results found.</p>
  const waiting = <div role="status" class="skeletons" aria-label="Loading channels">
    {Array.from({ length: 8 }, (_, i) => <div key={i} />)}
  </div>
  const error = <p class="no-results" role="status">{directory.denied ? 'Twitch access declined.' : 'Couldn’t load this list.'} <button onClick={retry}>Retry</button></p>
  const front = view.kind === 'home'
  if (front) {
    const channels = data ? rows : fallback
    const live = channels.filter(row => row.live)
    const chosen = data?.shortcuts.filter(row => row.live && row.thumbnail) ?? []
    return <main class="directory discovery">
      {failed && connected ? error : loading ? waiting : <>
        <Featured rows={chosen.length >= 5 ? chosen : live.length > 1 ? live : channels} preview={preview} />
        {data ? <Channels rows={channels.slice(0, 12)} shelf heading={<a href="#/directory/all">Live on Twitch</a>} /> : <>
          <h1 class="small">Channels to <span>explore</span></h1>
          <Channels rows={channels} />
        </>}
        {data && !channels.length && <p class="no-results">No live channels.</p>}
        {games.length > 0 && <Categories games={games} shelf />}
        {data && channels.length > 12 && <Channels rows={channels.slice(12)}
          heading={<>More <a href="#/directory/all">live channels</a></>} />}
      </>}
    </main>
  }
  const browse = view.kind === 'browse' || view.kind === 'live'
  const game = view.kind === 'game' && data?.games[0]
  const search = view.kind === 'search'
  return <main class="directory">
    {game ? <div class="game-heading">
      <img src={game.cover} alt="" referrerPolicy="no-referrer" />
      <div><h1>{game.name}</h1>{game.viewers && <strong>{compactCount(game.viewers)} viewers</strong>}</div>
    </div> : <h1>{browse ? 'Browse' : search ? view.query : view.kind === 'following' ? 'Following' : 'Category'}</h1>}
    {browse && <Genres value={genre} choose={next => { setTerm(''); setGenre(next) }} />}
    {browse && <nav class="directory-tabs">
      <a href="#/directory" aria-current={view.kind === 'browse' ? 'page' : undefined}>Categories</a>
      <a href="#/directory/all" aria-current={view.kind === 'live' ? 'page' : undefined}>Live Channels</a>
    </nav>}
    {search && <nav class="directory-tabs">
      {(['all', 'channels', 'categories'] as const).map(value =>
        <button key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>
          {value === 'all' ? 'Top' : value === 'channels' ? 'Channels' : 'Categories'}
        </button>)}
    </nav>}
    {!search && <div class="filters">
      {view.kind === 'following' ?
        <form onSubmit={e => {
          e.preventDefault()
          const term = String(new FormData(e.currentTarget).get('q')).trim()
          if (term && !/[:/?&=]/.test(term)) location.hash = searchLink(term)
        }}>
          <input name="q" required placeholder="Find channels" aria-label="Find channels" maxLength={100} />
          <button aria-label="Search"><Search size={17} /></button>
        </form> : <label class="filter-field"><Search size={17} />
          <input type="search" aria-label={view.kind === 'browse' ? 'Filter categories' : 'Filter channels'}
            placeholder={view.kind === 'browse' ? 'Search categories' : 'Filter by channel or tag'} value={term}
            onInput={e => setTerm(e.currentTarget.value)} />
        </label>}
      <Sort onChange={setSort} />
    </div>}
    {loading ? waiting : failed ? error : <>
      {(view.kind === 'browse' || (search && tab !== 'channels') || (genre && view.kind === 'live' && !rows.length)) && <>
        {search && games.length > 0 && <h2>Categories</h2>}
        <Categories games={games} />
      </>}
      {view.kind !== 'browse' && tab !== 'categories' && <>
        {rows.length > 0 && (search || view.kind === 'following' || game) && <h2>{search ? 'Channels' : 'Live channels'}</h2>}
        <Channels rows={rows} />
      </>}
      {(search ? (!games.length || tab === 'channels') && (!rows.length || tab === 'categories')
        : view.kind === 'browse' ? !games.length : !rows.length && !(genre && games.length)) && empty}
    </>}
  </main>
}
