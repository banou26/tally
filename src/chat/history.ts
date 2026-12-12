import type { ChatEvent, ChatMessage } from './irc'

/** A removed row can retain text only while the viewer has explicitly enabled it. */
export type Row = ChatMessage & { removed?: boolean }

const remove = (row: Row, restore: boolean): Row => restore ? { ...row, removed: true }
  : { ...row, removed: true, text: '', emotes: [] }

/** Keep one bounded room in memory. Clear events apply either to one account or to everybody. */
export const updateRows = (rows: Row[], event: ChatEvent, restore: boolean) => {
  if (event.type === 'message') return [...rows.slice(-299), event.message]
  if (event.type === 'delete') return rows.map(row => row.id === event.id ? remove(row, restore) : row)
  if (event.type === 'clear') return rows.map(row => {
    const matches = event.userId && row.userId ? row.userId === event.userId
      : event.login ? row.login === event.login : !event.userId
    return matches ? remove(row, restore) : row
  })
  return rows
}
