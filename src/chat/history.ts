import type { ChatEvent, ChatMessage } from './irc'

/** A removed row can retain text only while the viewer has explicitly enabled it. */
export type Row = ChatMessage & { removed?: boolean, earlier?: boolean }

export type Moderation = Extract<ChatEvent, { type: 'delete' | 'clear' }>

// Twitch's rendered chat has no IRC identifiers. Use author and body for overlap.
const overlaps = (old: Row, next: Row) => old.id === next.id ||
  (old.id.startsWith('twitch:') && old.login === next.login && old.text === next.text)

/** Put the earlier snapshot before live traffic without reviving messages removed during the read. */
export const prependHistory = (rows: Row[], earlier: ChatMessage[], changes: Moderation[]) => {
  const live = rows.filter(row => !row.earlier)
  let history: Row[] = []
  for (const row of earlier) {
    if (!live.some(next => overlaps(row, next)) && !history.some(item => item.id === row.id)) {
      history.push({ ...row, earlier: true })
    }
  }
  for (const change of changes) history = updateRows(history, change, false)
  return history.filter(row => !row.removed).concat(live).slice(-300)
}

const remove = (row: Row, restore: boolean): Row => restore ? { ...row, removed: true }
  : { ...row, removed: true, text: '', emotes: [] }

/** Keep one bounded room in memory. Clear events apply either to one account or to everybody. */
export const updateRows = (rows: Row[], event: ChatEvent, restore: boolean) => {
  if (event.type === 'message') {
    if (rows.some(row => row.id === event.message.id)) return rows
    return [...rows.slice(-299), event.message]
  }
  if (event.type === 'delete') {
    const known = rows.some(row => row.id === event.id)
    return rows.map(row => {
      const possible = !known && row.id.startsWith('twitch:') && (!event.login || event.login === row.login)
      return row.id === event.id || possible ? remove(row, restore) : row
    })
  }
  if (event.type === 'clear') return rows.map(row => {
    const matches = event.userId && row.userId ? row.userId === event.userId
      : event.login ? row.login === event.login : !event.userId
    return matches ? remove(row, restore) : row
  })
  return rows
}
