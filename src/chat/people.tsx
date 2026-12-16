import { useLayoutEffect, useState } from 'preact/hooks'
import { chatError, type ChatAccount, type ChatViewer } from './account'
import { primaryRole } from './filters'
import type { RoleList } from './commands'
import type { Row } from './history'

const groups = {
  broadcasters: 'Broadcaster', staff: 'Staff', moderators: 'Moderators', vips: 'VIPs', chatbots: 'Chat bots', viewers: 'Viewers',
}
type Group = keyof typeof groups
type Chatters = Partial<Record<Group, { login: string }[]>> & { count?: number }
type Community = { channel?: { id?: string, chatters?: Chatters } }

const chattersQuery = (role?: RoleList) => `query TallyChatters($login: String!) {
  currentUser { id }
  channel(name: $login) {
    id chatters { ${role ? role + ' { login }' :
      'count broadcasters { login } staff { login } moderators { login } vips { login } chatbots { login } viewers { login }'} }
  }
}`

// A badge describes its own room and the moment that message was written.
const recentRoles = (rows: Row[], role: RoleList): Chatters => {
  const latest = new Map<string, Row>()
  for (const row of rows) if (!row.removed && !row.shared && !row.notice) latest.set(row.login, row)
  const badge = role === 'moderators' ? 'moderator' : 'vip'
  return { [role]: [...latest.values()].filter(row => primaryRole(row.badges) === badge) }
}

/** Read the channel list only while requested. Names are session-only and never counted as messages. */
export const People = ({ account, viewer, login, select, muted, recent, role, rows }: {
  account?: ChatAccount, viewer?: ChatViewer, login: string, role?: RoleList, rows: Row[],
  muted: string[], recent: () => void, select: (name: string) => void,
}) => {
  const [data, setData] = useState<Chatters>()
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(100)
  const [attempt, setAttempt] = useState(0)
  useLayoutEffect(() => {
    let current = true
    setError('')
    setData(undefined)
    if (!account || !viewer) return
    void account.query<Community>(chattersQuery(role), { login }).then(({ channel }) => {
      if (!channel?.chatters || channel.id !== viewer.channelID || (role && !Array.isArray(channel.chatters[role]))) throw Error()
      if (current) setData(channel.chatters)
    }).catch(error => { if (current) setError(chatError(error, 'Chatter list unavailable.')) })
    return () => { current = false }
  }, [account, viewer?.id, viewer?.channelID, login, attempt, role])
  const local = role && (!account || !viewer || error) ? recentRoles(rows, role) : undefined
  const people = local ?? data
  const seen = new Set(muted)
  const term = search.toLowerCase().trim().replace(/^@/, '')
  let total = 0
  const lists = (role ? [role] : Object.keys(groups) as Group[]).map(groupName => {
    const group = people?.[groupName]
    if (!Array.isArray(group)) return
    const names: string[] = []
    for (const item of group) {
      const name = item?.login
      if (typeof name !== 'string' || !/^[a-z0-9_]{1,25}$/.test(name) || !name.includes(term) || seen.has(name)) continue
      seen.add(name)
      if (++total <= limit) names.push(name)
    }
    if (!names.length) return
    return <div key={groupName}>
      {!role && <h3 class="chat-group">{groups[groupName]}</h3>}
      <ul>{names.map(name => <li key={name}>
        <button class="chat-name" onClick={() => select(name)}>{name}</button>
      </li>)}</ul>
    </div>
  })
  return <div class="chatters-list">
    <input type="search" aria-label="Find in chat" placeholder="Find in chat" value={search}
      onInput={event => { setSearch(event.currentTarget.value); setLimit(100) }} />
    {local && <h3 class="chat-group">{role === 'moderators' ? 'Recent moderators' : 'Recent VIPs'}</h3>}
    {!role && data && Number.isSafeInteger(data.count) && <p>{data.count} in chat</p>}
    {error && !local ? <><p role="status">{error}</p><div class="chat-control-buttons">
      <button onClick={recent}>Recent chatters</button><button onClick={() => setAttempt(n => n + 1)}>Retry</button>
    </div></>
      : !people ? <p role="status">Loading…</p> : !total ? <p role="status">No matches</p> : lists}
    {total > limit && <button onClick={() => setLimit(n => n + 100)}>Show more</button>}
  </div>
}
