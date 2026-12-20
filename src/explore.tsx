import { useEffect, useState } from 'preact/hooks'
import { ChevronLeft, ChevronRight, Heart } from 'lucide-preact'
import type { View, useDirectory } from './directory'
import { compactCount, smallerRooms, type Category } from './catalog'
import { collection, useCollection } from './collection'
import type { Channel } from './twitch'
import { Categories, Channels, Featured, usePreviewFallback, useSpotlight } from './featured'
import { Genres, inGroup, relatedCategories, roomInGroup, type Genre } from './genres'
import { Density, FilterField, Language, matchesLanguage, ordered, roomHeading, smallRoom, Sort, type SortOrder } from './discovery-filters'
import { SearchResults } from './discovery-search'
import { Loading } from './loading'

type Directory = ReturnType<typeof useDirectory>
type Props = {
  view: Exclude<View, { kind: 'following' | 'clips' }>
  directory: Directory
  connected: boolean
  preview: boolean
  openSearch?: () => void
}

const Home = ({ directory, connected, preview }: Omit<Props, 'view'>) => {
  const { data, failed, retry, pending } = directory
  const { hidden } = useCollection()
  const fallback = usePreviewFallback(!!failed && !connected)
  const visible = (row: Channel) => !hidden.includes(row.login)
  const channels = (data?.channels ?? fallback).filter(visible)
  const live = channels.filter(row => row.live)
  const chosen = data?.shortcuts.filter(row => row.live && row.thumbnail && visible(row)) ?? []
  const picks = chosen.length >= 5 ? chosen : live.length > 1 ? live : channels
  const spotlight = useSpotlight(picks.length > 1 ? picks : [])
  const rows = channels.filter(row => row.login !== spotlight.current?.login)
  const games = data?.games ?? []
  if (pending && !data) return <Loading label="Loading channels" kind="home" />
  if (failed && connected) return <DirectoryError directory={directory} />
  return <>
    <Featured {...spotlight} preview={preview} home />
    {data ? <>
      {!!rows.length && <Channels rows={rows.slice(0, 12)} shelf heading={<a href="#/directory/all">Live on Twitch</a>} />}
      {!channels.length && <p class="no-results">No live channels.</p>}
      {!!games.length && <Categories games={games} shelf />}
      {rows.length > 12 && <Channels rows={rows.slice(12)} heading={<>More <a href="#/directory/all">live channels</a></>} />}
    </> : <>
      {failed && <p class="no-results" role="status">Couldn’t load live directory. <button type="button" onClick={retry}>Retry</button></p>}
      <h1 class="small">Channels to explore</h1>
      <Channels rows={rows} />
    </>}
  </>
}

const DirectoryError = ({ directory }: { directory: Directory }) => <p class="no-results" role="status">
  {directory.denied ? 'Twitch access declined.' : 'Couldn’t load this list.'} <button type="button" onClick={directory.retry}>Retry</button>
</p>

const More = ({ directory }: { directory: Directory }) => directory.expandError ?
  <p class="no-results" role="status">Couldn’t load more. <button type="button" onClick={directory.expand}>Retry</button></p> :
  directory.hasMore && <div class="expand-row">
    <button type="button" onClick={directory.expand} disabled={directory.expanding}>
      {directory.expanding ? 'Loading…' : 'Show more'}
    </button>
  </div>

const Back = () => <a class="back-link" href="#/directory"><ChevronLeft size={15} />Browse</a>

const SmallRooms = ({ directory, shelf }: { directory: Directory, shelf: boolean }) => {
  const { hidden, settings } = useCollection()
  const [result, setResult] = useState<{ key: string, rows?: Channel[] }>()
  const [attempt, retry] = useState(0)
  const languages = directory.languages
  const available = (row: Channel) => smallRoom(row) && !hidden.includes(row.login) && matchesLanguage(row, languages)
  const rows = (directory.data?.channels ?? []).filter(available)
  const load = !shelf || rows.length < 4
  const key = languages.join(',') + '/' + attempt
  useEffect(() => {
    if (!load) return
    const controller = new AbortController()
    const finish = (rows?: Channel[]) => {
      if (!controller.signal.aborted) setResult({ key, rows })
    }
    void smallerRooms(languages, controller.signal).then(finish, () => finish())
    return () => controller.abort()
  }, [load, key])
  const current = result?.key === key ? result : undefined
  const more = current?.rows?.filter(row => available(row) && row.thumbnail && row.game) ?? []
  const choices = [...new Map([...rows, ...more].map(row => [row.login, row])).values()]
  return <>
    {shelf ? <div class="section-heading">
      <h2>Smaller live rooms</h2>
      <a class="more-link" href="#/directory/small">See more<ChevronRight size={15} /></a>
    </div> : <>
      <Back />
      <div class="directory-heading">
        <div><h1>Smaller live rooms</h1>{!settings.hideCounts && <p>Under 2500 viewers</p>}</div>
        <Language languages={languages} choose={directory.setLanguages} />
      </div>
    </>}
    {choices.length ? <Channels rows={shelf ? choices.slice(0, 4) : choices} /> :
      !current ? <Loading label="Loading smaller live rooms" kind="streams" /> :
      !current.rows ? <p class="no-results" role="status">Couldn’t load smaller rooms. <button type="button" onClick={() => retry(n => n + 1)}>Retry</button></p> :
      <p class="no-results" role="status">No live matches.
        {!!languages.length && <button type="button" onClick={() => directory.setLanguages([])}>Any language</button>}
      </p>}
  </>
}

const Game = ({ game }: { game?: Category }) => {
  const { categories, settings } = useCollection()
  const followed = !!game && categories.some(row => row.slug === game.slug)
  return <>
    <Back />
    {game ? <div class="game-heading">
      <img alt="" referrerPolicy="no-referrer" src={game.cover} />
      <div>
        <h1>{game.name}</h1>
        <div class="game-info">
          {game.viewers && !settings.hideCounts && <span title={game.viewers}>{compactCount(game.viewers)} watching</span>}
          <button type="button" class="feed-button" aria-pressed={followed} onClick={() => collection.toggleCategory(game)}>
            <Heart size={16} fill={followed ? 'currentColor' : 'none'} />{followed ? 'Following' : 'Follow category'}
          </button>
        </div>
      </div>
    </div> : <h1>Category</h1>}
  </>
}

/** Public categories and the connected viewer's own lists use the same cards and keyboard links. */
export const Explore = ({ view, directory, connected, preview, openSearch }: Props) => {
  const { data, failed, pending, languages, setLanguages } = directory
  const { hidden, pins, categories: followed } = useCollection()
  const [sort, setSort] = useState<SortOrder>('')
  const [term, setTerm] = useState('')
  const [genre, setGenre] = useState<Genre>()
  const [asList, setList] = useState(false)
  const loading = pending && (!data || !!languages.length)
  if (view.kind === 'home') return <main class="directory discovery">
    <Home directory={directory} connected={connected} preview={preview} />
  </main>
  if (view.kind === 'search') return <main class="directory">
    <SearchResults query={view.query} data={data} retrySearch={directory.retry} pending={loading} languages={languages} choose={setLanguages} edit={openSearch} />
    {failed && <DirectoryError directory={directory} />}
  </main>
  if (view.kind === 'live' && view.small) return <main class="directory"><SmallRooms directory={directory} shelf={false} /></main>
  const browse = view.kind === 'browse'
  const category = view.kind === 'game'
  const game = category ? data?.games.find(row => row.slug === view.slug) : undefined
  const related = game && relatedCategories(game, [...data?.related ?? [], ...directory.games])
  const match = (str: string) => str.toLowerCase().includes(term.trim().toLowerCase())
  const rows = ordered((data?.channels ?? []).filter(row =>
    !hidden.includes(row.login) && match([row.name, row.login, row.title, row.game, ...row.tags ?? []].join(' ')) &&
    (!genre || roomInGroup(genre, row))), sort, pins)
  const source = browse ? [...new Map([...followed, ...data?.games ?? []].map(row => [row.slug, row])).values()] : data?.games ?? []
  const games = ordered(source.filter(game => match([game.name, ...game.tags].join(' ')) && (!genre || inGroup(genre, game))), sort)
  const reset = () => { setTerm(''); setGenre(undefined); if (!browse) setLanguages([]) }
  const fallbackGames = view.kind === 'live' && genre && !languages.length && !rows.length && games.length > 0
  const language = <Language languages={languages} choose={setLanguages} />
  return <main class="directory">
    {category ? <>
      {loading && !game ? <><Back /><div class="game-heading shimmer" aria-hidden="true" /></> : <Game game={game} />}
      <div class="directory-controls">
        <h2 aria-live="polite">{roomHeading(languages, 'Live channels')}</h2>
        <div class="directory-actions">{language}<Sort order={sort} choose={setSort} /></div>
      </div>
    </> : <>
      <div class="directory-heading">
        <h1>Browse</h1>
        <FilterField term={term} change={setTerm} name={browse ? 'Filter categories' : 'Filter channels'}
          placeholder={browse ? 'Find a category' : 'Find a channel or tag'} />
      </div>
      {!browse && <div class="directory-controls">
        <div class="live-heading">
          <h2 aria-live="polite">{roomHeading(languages, 'Live channels')}</h2>
          {!languages.length && !loading && !failed && <span>{rows.length}</span>}
        </div>
        <div class="directory-actions"><Sort order={sort} choose={setSort} icon /><Density asList={asList} choose={setList} /></div>
      </div>}
      <div class="filters">
        <Genres value={genre} choose={setGenre} />
        {browse ? <Sort categories order={sort} choose={setSort} /> : language}
      </div>
    </>}
    {loading ? <Loading kind={browse ? 'games' : 'streams'} label={browse ? 'Loading categories' : 'Loading channels'} /> :
      failed ? <DirectoryError directory={directory} /> : <>
        {browse || fallbackGames ? !!games.length && <Categories games={games} /> : !!rows.length && <Channels rows={rows} asList={asList} />}
        {(browse ? !games.length : !rows.length && !fallbackGames) && <p class="no-results" role="status">
          <span>{browse ? 'No matching categories.' : 'No results found.'}</span>
          {(term || genre || (!browse && !!languages.length)) && <button type="button" onClick={reset}>Reset filters</button>}
        </p>}
        {(browse || category) && <More directory={directory} />}
        {browse && <SmallRooms directory={directory} shelf />}
        {!!related?.length && <>
          <div class="section-heading"><h2>More to explore</h2></div>
          <Categories games={related} />
        </>}
      </>}
    {!category && <div class="section-heading">
      <a class="more-link" href={browse ? '#/directory/all' : '#/directory'}>{browse ? 'Live Channels' : 'Categories'}<ChevronRight size={15} /></a>
    </div>}
  </main>
}
