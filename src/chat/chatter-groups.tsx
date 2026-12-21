import { Bot, ChevronDown, Gem, MessagesSquare, Search, ShieldCheck, Star, Sword, UsersRound, Video } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { useId, useMemo, useState } from 'preact/hooks'
import { isBotMessage, primaryRole } from './filters'
import type { Row } from './history'
import type { RoleList } from './commands'
import './chatter-groups.css'

const groups = {
  broadcasters: ['Broadcaster', Video, '#d62526'],
  staff: ['Staff', ShieldCheck, '#5264bc'],
  moderators: ['Moderators', Sword, '#008639'],
  vips: ['VIPs', Gem, '#c6127a'],
  chatbots: ['Chat bots', Bot, '#007e87'],
  subscribers: ['Subscribers', Star, '#7c53cc'],
  viewers: ['Viewers', UsersRound, '#60616e'],
  shared: ['Shared chat', MessagesSquare, '#516889'],
} as const
type Group = keyof typeof groups
const order = Object.keys(groups) as Group[]
type Person = { login: string, displayName?: string }

/** People can belong to several named roles. Viewers is the catch-all group. */
export type ChatterGroups<T extends Person> = Partial<Record<Group, T[]>>

const recentGroup = (row: Row): Group => {
  if (row.shared) return 'shared'
  if (row.badges?.some(b => b.set === 'staff')) return 'staff'
  switch (primaryRole(row.badges)) {
    case 'broadcaster': return 'broadcasters'
    case 'moderator': return 'moderators'
    case 'vip': return 'vips'
    case 'subscriber': return 'subscribers'
    default: return 'viewers'
  }
}

/** Keep the last visible author for each login. Badges from a shared room
 * never confer roles in this room. A bot can also moderate the channel. */
export const groupRecent = (rows: Row[]) => {
  const latest = new Map<string, Row>()
  for (const row of rows) if (!row.removed && row.login) latest.set(row.login, row)
  const result: ChatterGroups<Row> = {}
  for (const row of latest.values()) {
    const group = recentGroup(row)
    const bot = !row.shared && isBotMessage(row)
    if (bot) (result.chatbots ??= []).push(row)
    if (!bot || group !== 'viewers') (result[group] ??= []).push(row)
  }
  return result
}

const name = (person: Person) => person.displayName || person.login
const pageSize = 100

const Section = <T extends Person,>({ group, matches, render, single, collapsed, toggle }: {
  group: Group, matches: T[], render: (person: T) => ComponentChildren,
  single: boolean, collapsed: boolean, toggle: () => void,
}) => {
  const id = useId()
  const [limit, setLimit] = useState(pageSize)
  const [title, Icon, background] = groups[group]
  return <section class="chatter-group" aria-label={title}>
    {!single && <h3><button type="button" aria-expanded={!collapsed} aria-controls={id} onClick={toggle}
      aria-label={title} aria-description={String(matches.length)}>
      <span class="role-icon" style={{ background }}><Icon size={15} strokeWidth={2.5} aria-hidden="true" /></span>
      {title}<span class="role-count">{matches.length}</span>
      <ChevronDown size={16} aria-hidden="true" />
    </button></h3>}
    <div id={id} hidden={collapsed}>
      {!collapsed && <>
        <ul>{matches.slice(0, limit).map(person => <li key={person.login}>{render(person)}</li>)}</ul>
        {matches.length > limit && <button type="button" onClick={() => setLimit(n => n + pageSize)}>Show more</button>}
      </>}
    </div>
  </section>
}

/** One searchable list for the connected roster, recent authors and role commands.
 * Searching opens matching groups without changing the viewer's previous folds. */
export const ChatterList = <T extends Person,>({ lists, render, count, recent, only, status, heading }: {
  lists: ChatterGroups<T>, render: (person: T) => ComponentChildren, count?: number, recent?: boolean,
  only?: RoleList, status?: ComponentChildren, heading?: string,
}) => {
  const [search, setSearch] = useState('')
  const [folded, setFolded] = useState<Group[]>([])
  const [filteredFolds, setFilteredFolds] = useState<Group[]>([])
  const term = search.trim().toLowerCase().replace(/^@/, '')
  const closed = term ? filteredFolds : folded
  const change = term ? setFilteredFolds : setFolded
  const label = recent ? 'Find a chatter' : 'Find in chat'
  const sections = useMemo(() => (only ? [only] : order).flatMap(group => {
    const matches = lists[group]?.filter(person => person.login.includes(term) || name(person).toLowerCase().includes(term))
    if (!matches?.length) return []
    return [{ group, matches: matches.sort((a, b) => name(a).localeCompare(name(b))) }]
  }), [lists, only, term])
  return <div class="chatters-list">
    <div class="chatter-filter">
      <label><Search size={16} aria-hidden="true" />
        <input type="search" aria-label={label} placeholder={label} value={search}
          onInput={event => { setSearch(event.currentTarget.value); setFilteredFolds([]) }} />
      </label>
      {Number.isSafeInteger(count) && <small>{count} in chat</small>}
    </div>
    <div class="chatter-results" key={term}>
      {heading && <h3 class="chat-group">{heading}</h3>}
      {status ?? (sections.length ? sections.map(({ group, matches }) => {
        const collapsed = closed.includes(group)
        return <Section key={group} group={group} matches={matches} render={render} single={!!only} collapsed={collapsed}
          toggle={() => change(collapsed ? closed.filter(key => key !== group) : [...closed, group])} />
      }) : <p role="status">{recent && !term ? 'No recent chatters' : 'No matches'}</p>)}
    </div>
  </div>
}
