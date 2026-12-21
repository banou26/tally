import { useLayoutEffect, useMemo, useState } from 'preact/hooks'
import { chatError, type ChatAccount, type ChatViewer } from './account'
import { ChatterList, type ChatterGroups } from './chatter-groups'
import { KNOWN_BOTS, primaryRole } from './filters'
import type { RoleList } from './commands'
import type { Row } from './history'

const groups = ['broadcasters', 'staff', 'moderators', 'vips', 'chatbots', 'viewers'] as const
type Chatter = { login: string }
type Chatters = Partial<Record<typeof groups[number], Chatter[]>> & { count?: number }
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

// Twitch can repeat a bot in Moderators and Chat bots. De-duplicate within
// each group and remove named roles from the general viewer list only.
const roster = (data: Chatters | undefined, muted: string[], broadcaster: string) => {
  const lists: ChatterGroups<Chatter> = {}
  const hidden = new Set(muted)
  const assigned = new Set<string>()
  const bots = new Set<string>()
  for (const group of groups) {
    const people = data?.[group]
    if (!Array.isArray(people)) continue
    const names = new Set<string>()
    for (const member of people) {
      const login = member?.login
      if (typeof login !== 'string' || !/^[a-z0-9_]{1,25}$/.test(login) || hidden.has(login)) continue
      if (login !== broadcaster && (group === 'chatbots' || KNOWN_BOTS.has(login))) bots.add(login)
      if (group === 'viewers' && (assigned.has(login) || bots.has(login))) continue
      names.add(login)
      assigned.add(login)
    }
    if (group !== 'chatbots') lists[group] = Array.from(names, login => ({ login }))
  }
  lists.chatbots = Array.from(bots, login => ({ login }))
  return lists
}

/** Read the channel list only while requested. Names are session-only and never counted as messages. */
export const People = ({ account, viewer, login, select, muted, recent, role, rows }: {
  account?: ChatAccount, viewer?: ChatViewer, login: string, role?: RoleList, rows: Row[],
  muted: string[], recent: () => void, select: (name: string) => void,
}) => {
  const [data, setData] = useState<Chatters>()
  const [error, setError] = useState('')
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
  const lists = useMemo(() => roster(local ?? data, muted, login), [local, data, muted, login])
  const label = role === 'moderators' ? 'Recent moderators' : 'Recent VIPs'
  const status = error && !local ? <><p role="status">{error}</p><div class="chat-control-buttons">
    <button onClick={recent}>Recent chatters</button><button onClick={() => setAttempt(n => n + 1)}>Retry</button>
  </div></> : !local && !data ? <p role="status">Loading…</p> : undefined
  return <ChatterList lists={lists} only={role} count={role ? undefined : data?.count}
    heading={local ? label : undefined} status={status}
    render={({ login }) => <button type="button" class="chat-name" aria-haspopup="dialog" onClick={() => select(login)}>{login}</button>} />
}
