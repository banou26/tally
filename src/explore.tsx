import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ArrowDownWideNarrow, ChevronDown, Search } from 'lucide-preact'
import type { View, useDirectory } from './directory'
import { Menu } from './ui'
import { compactCount, viewerCount } from './catalog'
import { Categories, Channels, Featured, usePreviewFallback } from './featured'
import { Genres, inGroup, type Genre } from './genres'
import { Loading } from './loading'
import './language.css'

type Props = { view: Exclude<View, { kind: 'following' | 'clips' }>, directory: ReturnType<typeof useDirectory>, connected: boolean, preview: boolean }

const list = new Intl.ListFormat('en')
const names = new Intl.DisplayNames('en', { type: 'language' })
const label = (code: string) => code === 'OTHER' ? 'Other' : code === 'ASL' ? 'American Sign Language'
  : code === 'ZH_HK' ? 'Cantonese' : code === 'TL' ? 'Tagalog' : names.of(code) ?? code
const normalize = (text: string) => text.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase()
const codes = 'ASL AR BG ZH_HK CA ZH CS DA NL EN FI FR DE EL HI HU ID IT JA KO MS NO PL PT RO RU SK ES SV TL TH TR UK VI OTHER'.split(' ')
const choice = (code: string) => {
  const native = code === 'ZH_HK' ? '廣東話' : code.length === 2 ? new Intl.DisplayNames(code, { type: 'language' }).of(code) : ''
  return { code, search: normalize([code, label(code), native].join(' ')) }
}

const LanguageOptions = ({ value, choose }: { value: string[], choose: (codes: string[]) => void }) => {
  // Put selected languages first on open, then keep the list still under the pointer.
  const [choices] = useState(() => [...value, ...codes.filter(code => !value.includes(code))].map(choice))
  const input = useRef<HTMLInputElement>(null)
  const [search, setSearch] = useState('')
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }) }, [])
  const term = normalize(search.trim())
  const options = choices.filter(option => option.search.includes(term))
  return <div class="language-options" onKeyDown={e => {
    if (e.isComposing || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
    const fields = [...e.currentTarget.querySelectorAll('input')]
    const index = fields.indexOf(e.target as HTMLInputElement)
    e.preventDefault()
    if (e.key === 'Enter') {
      if (index > 0 || term) fields[index || 1]?.click()
      else fields[1]?.focus()
    } else fields[(index + fields.length + (e.key === 'ArrowUp' ? -1 : 1)) % fields.length]?.focus()
  }}>
    <label class="language-search"><Search size={16} />
      <input ref={input} type="search" aria-label="Search languages" placeholder="Search languages"
        value={search} onInput={e => setSearch(e.currentTarget.value)} />
    </label>
    {!term && <label><input type="checkbox" checked={!value.length} onChange={() => choose([])} />All languages</label>}
    {options.map(({ code }) => <label key={code}>
      <input type="checkbox" checked={value.includes(code)}
        onChange={e => choose(e.currentTarget.checked ? [...value, code] : value.filter(item => item !== code))} />
      {label(code)}
    </label>)}
    {!options.length && <p role="status">No languages found.</p>}
  </div>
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
      : (viewerCount(b.viewers) - viewerCount(a.viewers)) * (sort === 'high' ? 1 : -1))
  }
  const match = (str: string) => str.toLowerCase().includes(term.trim().toLowerCase())
  const rows = ordered((data?.channels ?? []).filter(row => match([row.name, row.login, row.title, row.game, ...row.tags ?? []].join(' ')) &&
    (!genre || inGroup(genre, { slug: row.gameSlug || '', tags: row.tags ?? [] }))))
  const games = ordered((data?.games ?? []).filter(game => match([game.name, ...game.tags].join(' ')) && (!genre || inGroup(genre, game))))
  const canFilter = view.kind === 'live' || view.kind === 'game'
  const languages = canFilter ? directory.languages : []
  const loading = pending && (!data || !!languages.length)
  const empty = <p class="no-results" role="status">No results found.</p>
  const error = <p class="no-results" role="status">{directory.denied ? 'Twitch access declined.' : 'Couldn’t load this list.'} <button onClick={retry}>Retry</button></p>
  const front = view.kind === 'home'
  if (front) {
    const channels = data ? rows : fallback
    const live = channels.filter(row => row.live)
    const chosen = data?.shortcuts.filter(row => row.live && row.thumbnail) ?? []
    return <main class="directory discovery">
      {failed && connected ? error : loading ? <Loading label="Loading channels" kind="home" /> : <>
        <Featured rows={chosen.length >= 5 ? chosen : live.length > 1 ? live : channels} preview={preview} />
        {data ? <Channels rows={channels.slice(0, 12)} shelf heading={<a href="#/directory/all">Live on Twitch</a>} /> : <>
          {failed && <p class="no-results" role="status">Couldn’t load live directory. <button onClick={retry}>Retry</button></p>}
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
  const categories = view.kind === 'browse' || (search && tab !== 'channels')
  return <main class="directory">
    {game ? <div class="game-heading">
      <img alt="" referrerPolicy="no-referrer" src={game.cover} />
      <div><h1>{game.name}</h1>{game.viewers && <strong>{compactCount(game.viewers)} viewers</strong>}</div>
    </div> : loading && view.kind === 'game' ? <div class="game-heading" aria-hidden="true">
      <span class="shimmer loading-cover" /><span class="shimmer loading-heading" />
    </div> : <h1>{browse ? 'Browse' : search ? view.query : 'Category'}</h1>}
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
      {canFilter && <Menu name="Language" className="language-menu" align="left" groupName="Filter by language"
        icon={<>Language<ChevronDown size={15} /></>}>
        <LanguageOptions value={languages} choose={directory.setLanguages} />
      </Menu>}
      <label class="filter-field"><Search size={17} />
        <input type="search" aria-label={view.kind === 'browse' ? 'Filter categories' : 'Filter channels'}
          placeholder={view.kind === 'browse' ? 'Search categories or tags' : 'Search tags'} value={term}
          onInput={e => setTerm(e.currentTarget.value)} />
      </label>
      <Sort onChange={setSort} />
    </div>}
    {!!languages.length && <h2 class="language-heading" aria-live="polite">Channels in <span>{list.format(languages.map(label))}</span></h2>}
    {loading ? <Loading kind={categories ? 'games' : 'streams'} label={categories ? 'Loading categories' : 'Loading channels'}
      heading={search || (view.kind === 'game' && !languages.length)} /> : failed ? error : <>
      {(categories || (genre && view.kind === 'live' && !languages.length && !rows.length)) && <>
        {search && games.length > 0 && <h2>Categories</h2>}
        <Categories games={games} />
      </>}
      {view.kind !== 'browse' && tab !== 'categories' && <>
        {rows.length > 0 && !languages.length && (search || game) && <h2>{search ? 'Channels' : 'Live channels'}</h2>}
        <Channels rows={rows} />
      </>}
      {(search ? (!games.length || tab === 'channels') && (!rows.length || tab === 'categories')
        : view.kind === 'browse' ? !games.length : !rows.length && !(genre && games.length && !languages.length)) && empty}
      {(view.kind === 'browse' || view.kind === 'game') && (directory.expandError ?
        <p class="no-results" role="status">Couldn’t load more. <button type="button" onClick={directory.expand}>Retry</button></p> :
        directory.hasMore && <div class="expand-row">
          <button type="button" onClick={directory.expand} disabled={directory.expanding}>
            {directory.expanding ? 'Loading…' : 'Show more'}
          </button>
        </div>)}
    </>}
  </main>
}
