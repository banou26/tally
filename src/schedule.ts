import { publicQuery } from './catalog'
import type { Reminder } from './collection'
import { targetOf } from './routes'

type Period = { startAt?: string, endAt?: string }
type Segment = Period & { title?: string, isCancelled?: boolean, categories?: { name?: string }[] }
type Agenda = { user?: { login?: string, channel?: { schedule?: { interruption?: Period, segments?: Segment[] | null } } } }

/** A reminder identifies the original event even if it spans two calendar days. */
export type Broadcast = Reminder & { ends?: number, category?: string, canceled: boolean }

const broadcasts = (data: Agenda, login: string, name: string) => {
  const calendar = data.user?.channel?.schedule
  if (data.user?.login?.toLowerCase() !== login || !Array.isArray(calendar?.segments)) return []
  const pause = Date.parse(calendar.interruption?.startAt ?? '')
  const resume = Date.parse(calendar.interruption?.endAt ?? '')
  const rows = new Map<number, Broadcast>()
  for (const segment of calendar.segments.slice(0, 100)) {
    const starts = Date.parse(segment?.startAt ?? '')
    const ends = Date.parse(segment?.endAt ?? '')
    const title = typeof segment?.title === 'string' ? segment.title.trim().slice(0, 180) : ''
    if (!title || !Number.isFinite(starts) || ends <= starts || segment.endAt && !Number.isFinite(ends)) continue
    const category = segment.categories?.[0]?.name
    rows.set(starts, {
      login, name, title, starts, key: login + '/' + starts,
      ends: Number.isFinite(ends) ? ends : undefined,
      category: typeof category === 'string' ? category.trim().slice(0, 100) : undefined,
      canceled: segment.isCancelled === true || starts >= pause && starts < resume,
    })
  }
  return [...rows.values()].sort((a, b) => a.starts - b.starts)
}

/** The small profile shelf offers reminders only for upcoming broadcasts. */
export const parseSchedule = (data: Agenda, login: string, name: string, now: number) =>
  broadcasts(data, login, name).filter(row => !row.canceled && row.starts > now)

/** Local midnight, using calendar days rather than assuming every day lasts 24 hours. */
export const dayOf = (time: number, shift = 0) => {
  const date = new Date(time)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + shift).getTime()
}

/** The Twitch schedule week starts on Monday in the viewer's time zone. */
export const weekOf = (time: number) => dayOf(time, -((new Date(time).getDay() + 6) % 7))

const fields = '{ title startAt endAt isCancelled categories { name } }'

/** Read the public rolling schedule or one local week. Never submit account or reminder data. */
export const schedule = async (login: string, name: string, signal: AbortSignal, week?: number) => {
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') return []
  const query = week == null ? `query TallySchedule($login: String!) {
    user(login: $login) { login channel { schedule { interruption { startAt endAt } segments ${fields} } } }
  }` : `query TallySchedule($login: String!, $start: Time!, $offset: Int!) {
    user(login: $login) { login channel { schedule {
      interruption { startAt endAt }
      segments(startingWeekday: "MONDAY", utcOffsetMinutes: $offset, relativeDate: $start) ${fields}
    } } }
  }`
  const date = week == null ? undefined : new Date(week)
  const variables = date ? { login, start: date.toISOString(), offset: -date.getTimezoneOffset() } : { login }
  const data = await publicQuery<Agenda>(query, variables, signal)
  return week == null ? parseSchedule(data, login, name, Date.now()) : broadcasts(data, login, name)
}

const hour = (time: number) => {
  const date = new Date(time)
  return date.getHours() + date.getMinutes() / 60
}

/** Split overnight shows at local midnight. Very short or overlapping cards
 * get separate lanes so their titles and reminder buttons remain reachable. */
export const weekLayout = (week: number, rows: readonly Broadcast[]) => {
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = dayOf(week, index)
    const next = dayOf(day, 1)
    const shows = rows.flatMap(row => {
      if (row.starts >= next || (row.ends ?? row.starts + 1) <= day) return []
      const from = row.starts <= day ? 0 : hour(row.starts)
      const to = row.ends == null ? Math.min(24, from + 1) : row.ends >= next ? 24 : hour(row.ends)
      return [{ row, from, to }]
    })
    return { day, shows }
  })
  const all = days.flatMap(day => day.shows)
  const first = Math.max(0, Math.floor(Math.min(...all.map(slot => slot.from))) - 1)
  const last = Math.min(24, Math.ceil(Math.max(...all.map(slot => slot.to))) + 1)
  const hours = all.length ? Math.max(10, last - first) : 12
  const start = all.length ? Math.min(first, 24 - hours) : 9
  return {
    start, hours,
    days: days.map(({ day, shows }) => {
      const edges: number[] = []
      const slots = shows.map(({ row, from, to }) => {
        const span = Math.max(2.25, to - from)
        const left = Math.min(from - start, hours - span)
        let lane = edges.findIndex(edge => edge <= left)
        if (lane < 0) lane = edges.length
        edges[lane] = left + span
        return { row, lane, left: left / hours, width: span / hours }
      })
      return { day, slots, lanes: Math.max(1, edges.length) }
    }),
  }
}
