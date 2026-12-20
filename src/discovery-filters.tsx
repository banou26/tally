import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ArrowDownWideNarrow, ChevronDown, Globe, LayoutGrid, LayoutList, Search } from 'lucide-preact'
import { Menu } from './ui'
import { viewerCount } from './catalog'
import type { Channel } from './twitch'
import './language.css'

const list = new Intl.ListFormat('en')
const names = new Intl.DisplayNames('en', { type: 'language' })
const label = (code: string) => code === 'OTHER' ? 'Other' : code === 'ASL' ? 'American Sign Language'
  : code === 'ZH_HK' ? 'Cantonese' : code === 'TL' ? 'Tagalog' : names.of(code) ?? code
const normalize = (text: string) => text.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase()
const codes = 'ASL AR BG ZH_HK CA ZH CS DA NL EN FI FR DE EL HI HU ID IT JA KO MS NO PL PT RO RU SK ES SV TL TH TR UK VI OTHER'.split(' ')
const choice = (code: string) => {
  const native = code === 'ZH_HK' ? '廣東話' : code.length === 2 ? new Intl.DisplayNames(code, { type: 'language' }).of(code) : ''
  const names = [label(code), native].filter(Boolean).map(name => normalize(name!))
  return { code, names, search: normalize([code, ...names].join(' ')) }
}
const choicesByCode = new Map(codes.map(code => [code, choice(code)]))

const LanguageOptions = ({ value, choose }: { value: string[], choose: (codes: string[]) => void }) => {
  // Put selected languages first on open, then keep the list still under the pointer.
  const [choices] = useState(() => [...value, ...codes.filter(code => !value.includes(code))].map(code => choicesByCode.get(code)!))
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

/** Public directories filter on the broadcast field. Attached cards can have a language tag instead. */
export const matchesLanguage = (row: Channel, languages: string[], attached = false) =>
  !languages.length || (row.language ? languages.includes(row.language) :
    attached && languages.some(code => row.tags?.some(tag => choicesByCode.get(code)?.names.includes(normalize(tag)))))

/** A multi-select menu that retains the active choices while the listing refreshes. */
export const Language = ({ languages, choose }: { languages: string[], choose: (codes: string[]) => void }) =>
  <Menu name="Language" className="language-menu" groupName="Filter by language"
    icon={<><Globe size={15} /><span>{languages.length ? list.format(languages.map(label)) : 'Any language'}</span><ChevronDown size={14} /></>}>
    <LanguageOptions value={languages} choose={choose} />
  </Menu>

/** Name the applied language filters, including selections too long for the button. */
export const roomHeading = (languages: string[], fallback: string) =>
  languages.length ? 'Channels in ' + list.format(languages.map(label)) : fallback

const options = { '': 'Pinned first', high: 'Viewers', low: 'Small rooms', name: 'Name' }
/** The default preserves the provider order for unpinned entries. */
export type SortOrder = keyof typeof options

/** Sort categories or channels in place in the UI, without modifying the provider data. */
export const Sort = ({ order, choose, categories = false, icon = false }: {
  order: SortOrder, choose: (sort: SortOrder) => void, categories?: boolean, icon?: boolean,
}) => {
  const choices = categories ? { '': 'For you', high: 'Viewers', low: 'Fewest viewers', name: 'A to Z' } : options
  return <label class="sorting">
    {icon && <ArrowDownWideNarrow size={15} />}
    <span aria-hidden="true">{choices[order]}</span><ChevronDown size={14} />
    <select aria-label="Sort by" value={order} onChange={e => choose(e.currentTarget.value as SortOrder)}>
      {Object.entries(choices).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </label>
}

const count = (text: string) => {
  const number = viewerCount(text)
  return number || /^0(?:\s|$)/.test(text.trim()) ? number : undefined
}

/** Missing counts do not imply an audience of zero. */
export const smallRoom = (row: Channel) => row.live && (count(row.viewers) ?? Infinity) < 2500

/** A stable sort keeps an equal audience or an unknown count in provider order. */
export const ordered = <T extends { name: string, viewers: string, login?: string }>(rows: T[], sort: SortOrder, pins: string[] = []) => {
  if (!sort && !pins.length) return rows
  const position = (row: T) => {
    const index = row.login ? pins.indexOf(row.login) : -1
    return index < 0 ? pins.length : index
  }
  return rows.toSorted((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name, undefined, { numeric: true })
    if (!sort) return position(a) - position(b)
    const first = count(a.viewers)
    const second = count(b.viewers)
    if (first == null || second == null) return Number(first == null) - Number(second == null)
    return (second - first) * (sort === 'high' ? 1 : -1)
  })
}

/** Changing density never remounts a shelf or clears filters. */
export const Density = ({ asList, choose }: { asList: boolean, choose: (list: boolean) => void }) =>
  <div class="density" role="group" aria-label="Layout">
    <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={!asList} onClick={() => choose(false)}><LayoutGrid size={17} /></button>
    <button type="button" aria-label="List view" title="List view" aria-pressed={asList} onClick={() => choose(true)}><LayoutList size={17} /></button>
  </div>

/** A local filter. Keystrokes do not request new search results. */
export const FilterField = ({ name, placeholder, term, change }: {
  name: string, placeholder: string, term: string, change: (value: string) => void,
}) => <label class="filter-field"><Search size={18} />
  <input type="search" autoComplete="off" aria-label={name} placeholder={placeholder} value={term}
    onInput={event => change(event.currentTarget.value)} />
</label>
