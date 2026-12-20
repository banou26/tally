import { publicQuery } from './catalog'
import type { Reminder } from './collection'
import { targetOf } from './routes'

type Segment = { title?: string, startAt?: string, endAt?: string }
type Agenda = { user?: { login?: string, channel?: { schedule?: { segments?: Segment[] | null } } } }

/** Only show named upcoming broadcasts on this exact channel. Recurring segments get a separate reminder per date. */
export const parseSchedule = (data: Agenda, login: string, name: string, now: number): Reminder[] => {
  const segments = data.user?.channel?.schedule?.segments
  if (data.user?.login?.toLowerCase() !== login || !Array.isArray(segments)) return []
  const rows = new Map<number, Reminder>()
  for (const segment of segments.slice(0, 100)) {
    const starts = Date.parse(segment?.startAt ?? '')
    const title = typeof segment?.title === 'string' ? segment.title.trim().slice(0, 180) : ''
    if (!title || !Number.isFinite(starts) || starts <= now || Date.parse(segment.endAt ?? '') <= starts) continue
    rows.set(starts, { login, name, title, starts, key: login + '/' + starts })
  }
  return [...rows.values()].sort((a, b) => a.starts - b.starts)
}

/** Read Twitch's published schedule without account credentials or any implied subscription. */
export const schedule = async (login: string, name: string, signal: AbortSignal) => {
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') return []
  const data = await publicQuery<Agenda>(`query TallySchedule($login: String!) {
    user(login: $login) { login channel { schedule { segments { title startAt endAt } } } }
  }`, { login }, signal)
  return parseSchedule(data, login, name, Date.now())
}
