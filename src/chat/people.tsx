import { useLayoutEffect, useState } from 'preact/hooks'
import { chatError, type ChatAccount, type ChatViewer } from './account'

const groups = {
  broadcasters: 'Broadcaster', staff: 'Staff', moderators: 'Moderators', vips: 'VIPs', chatbots: 'Chat bots', viewers: 'Viewers',
}
type Group = keyof typeof groups
type Chatters = Partial<Record<Group, { login: string }[]>> & { count?: number }
type Community = { channel?: { id?: string, chatters?: Chatters } }

const chattersQuery = `query TallyChatters($login: String!) {
  currentUser { id }
  channel(name: $login) {
    id chatters { count broadcasters { login } staff { login } moderators { login } vips { login } chatbots { login } viewers { login } }
  }
}`

/** Read the channel list only while requested. Names are session-only and never counted as messages. */
export const People = ({ account, viewer, login, select, muted, recent }: {
  account: ChatAccount, viewer: ChatViewer, login: string, muted: string[], recent: () => void, select: (name: string) => void,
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
    void account.query<Community>(chattersQuery, { login }).then(({ channel }) => {
      if (!channel?.chatters || channel.id !== viewer.channelID) throw Error()
      if (current) setData(channel.chatters)
    }).catch(error => { if (current) setError(chatError(error, 'Chatter list unavailable.')) })
    return () => { current = false }
  }, [account, viewer.id, viewer.channelID, login, attempt])
  const seen = new Set(muted)
  const term = search.toLowerCase().trim().replace(/^@/, '')
  let total = 0
  const lists = (Object.keys(groups) as Group[]).map(role => {
    const group = data?.[role]
    if (!Array.isArray(group)) return
    const names: string[] = []
    for (const item of group) {
      const name = item?.login
      if (typeof name !== 'string' || !/^[a-z0-9_]{1,25}$/.test(name) || !name.includes(term) || seen.has(name)) continue
      seen.add(name)
      if (++total <= limit) names.push(name)
    }
    if (!names.length) return
    return <div key={role}>
      <h3 class="chat-group">{groups[role]}</h3>
      <ul>{names.map(name => <li key={name}>
        <button class="chat-name" onClick={() => select(name)}>{name}</button>
      </li>)}</ul>
    </div>
  })
  return <div class="chatters-list">
    <input type="search" aria-label="Find in chat" placeholder="Find in chat" value={search}
      onInput={event => { setSearch(event.currentTarget.value); setLimit(100) }} />
    {data && Number.isSafeInteger(data.count) && <p>{data.count} in chat</p>}
    {error ? <><p role="status">{error}</p><div class="chat-control-buttons">
      <button onClick={recent}>Recent chatters</button><button onClick={() => setAttempt(n => n + 1)}>Retry</button>
    </div></>
      : !data ? <p role="status">Loading…</p> : !total ? <p role="status">No matches</p> : lists}
    {total > limit && <button onClick={() => setLimit(n => n + 100)}>Show more</button>}
  </div>
}
