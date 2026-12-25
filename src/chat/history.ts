import type { ChatEvent, ChatMessage } from './irc'

/** A removed row can retain text only while the viewer has explicitly enabled it. A kept row has left the chat, but a search still finds it. */
export type Row = ChatMessage & { removed?: boolean, earlier?: boolean, kept?: boolean }

export type Moderation = Extract<ChatEvent, { type: 'delete' | 'clear' }>

/** Each group occupies one stripe. Anchor on the first retained line, even
 * if it now sits in the middle of a group extended by older history. */
export const rowStripes = (rows: readonly Row[], previous?: ReadonlyMap<string, boolean>,
  groups?: ReadonlyMap<string, { size: number }>) => {
  const colors = new Map<string, boolean>()
  const anchor = previous ? rows.findIndex(row => previous.has(row.id)) : -1
  const next = (i: number) => i + (groups?.get(rows[i]!.id)?.size ?? 1)
  let stripe = anchor >= 0 && !!previous?.get(rows[anchor]!.id)
  for (let i = 0; i < anchor; i = next(i)) if (next(i) <= anchor) stripe = !stripe
  for (let i = 0; i < rows.length;) {
    const color = groups ? stripe : previous?.get(rows[i]!.id) ?? stripe
    const end = next(i)
    while (i < end) colors.set(rows[i++]!.id, color)
    stripe = !color
  }
  return colors
}

/** Either copy of a message can identify another room. Keep that fact even when the other has richer content. */
export const withOrigin = (row: Row, other?: Row): Row => other?.shared && !row.shared ? { ...row, shared: true } : row

/** As many rows are the chat. */
export const chatRows = 300
/** While chat stands at an earlier moment, as many stay from there on, and the last ones of the room for the way back to live. */
export const waitingRows = 3000

/** The chat is the last rows, or those up to the moment at which it stands. Of the ones before, the last 50 that are for the viewer are kept. */
const bounded = (rows: Row[], mine?: (row: Row) => boolean, moment?: number): Row[] => {
  const end = moment == null ? rows.length : rows.findLastIndex(row => row.sentAt != null && row.sentAt <= moment) + 1
  const start = Math.max(0, end - chatRows)
  return [
    ...rows.slice(0, start).filter(row => row.kept || mine?.(row)).slice(-50).map(row => row.kept ? row : { ...row, kept: true }),
    ...rows.slice(start).filter((_, i, all) => i < waitingRows || i >= all.length - chatRows),
  ]
}

/** Put the earlier snapshot before live traffic without reviving messages removed during the read. */
export const prependHistory = (rows: Row[], earlier: ChatMessage[], changes: Moderation[], mine?: (row: Row) => boolean, moment?: number) => {
  const existing = new Map(rows.map(row => [row.id, row]))
  const snapshot = new Map<string, Row>()
  for (const row of earlier) {
    const prior = existing.get(row.id)
    if (prior?.removed) continue
    const duplicate = snapshot.get(row.id)
    snapshot.set(row.id, duplicate ? withOrigin(duplicate, row) : withOrigin(row, prior))
  }
  const live = rows.filter(row => !row.earlier).map(row => withOrigin(row, snapshot.get(row.id)))
  for (const row of live) snapshot.delete(row.id)
  let history: Row[] = [...snapshot.values()].map(row => ({ ...row, earlier: true }))
  for (const change of changes) history = updateRows(history, change, false)
  return bounded(history.filter(row => !row.removed).concat(live), mine, moment)
}

const remove = (row: Row, restore: boolean): Row => restore ? { ...row, removed: true, gifs: undefined }
  : { ...row, removed: true, text: '', emotes: [], gifs: undefined }

/** Keep one bounded room in memory. Clear events apply either to one account or to everybody. */
export const updateRows = (rows: Row[], event: ChatEvent, restore: boolean, mine?: (row: Row) => boolean, moment?: number) => {
  if (event.type === 'message') {
    const { message } = event
    const index = rows.findIndex(row => row.id === message.id)
    const previous = rows[index]
    if (!previous) return bounded([...rows, message], mine, moment)
    if (previous.removed) return rows
    const next = previous.earlier ? withOrigin(message, previous) : withOrigin(previous, message)
    return next === previous ? rows : rows.with(index, next)
  }
  if (event.type === 'delete') return rows.map(row => row.id === event.id ? remove(row, restore) : row)
  if (event.type === 'clear') return rows.map(row => {
    const matches = event.userId && row.userId ? row.userId === event.userId
      : event.login ? row.login === event.login : !event.userId
    return matches ? remove(row, restore) : row
  })
  return rows
}
