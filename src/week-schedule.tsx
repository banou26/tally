import { Bell, BellRing, CalendarDays, CalendarPlus, ChevronLeft, ChevronRight } from 'lucide-preact'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { compactCount, type Catalog } from './catalog'
import { collection, useCollection } from './collection'
import { clock } from './replay'
import { channelHref } from './routes'
import { dayOf, schedule, weekLayout, weekOf, type Broadcast } from './schedule'
import './week-schedule.css'

const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, { ...options, numberingSystem: 'latn' })
const weekday = format({ weekday: 'short' })
const dateLabel = format({ month: 'short', day: 'numeric' })
const dateFull = format({ month: 'short', day: 'numeric', year: 'numeric' })
const time = format({ hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
const zone = format({ timeZoneName: 'shortOffset' })
const dateInput = (day: number) => {
  const date = new Date(day)
  return new Date(day - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}

type Props = { id?: string, login: string, name: string, live?: Catalog['watchStream'], title?: string, game?: string }

/** Weekly channel guide. A scheduled slot does not itself prove the channel is live. */
export const WeekSchedule = ({ id, login, name, live, title, game }: Props) => {
  const [now, setNow] = useState(Date.now)
  const [selected, setSelected] = useState<number>()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ week: number, rows?: Broadcast[] }>()
  const { reminders, settings } = useCollection()
  const scroll = useRef<HTMLDivElement>(null)
  const today = dayOf(now)
  const week = selected ?? weekOf(now)
  const rows = result?.week === week ? result.rows : undefined
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()) }
    const timer = setInterval(tick, 15_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setResult(undefined)
    void schedule(login, login, signal, week).then(rows => {
      if (!signal.aborted) setResult({ week, rows })
    }, () => { if (!signal.aborted) setResult({ week }) })
    return () => controller.abort()
  }, [week, login, attempt])
  const layout = useMemo(() => weekLayout(week, rows ?? []), [week, rows])
  const started = Date.parse(live?.startedAt ?? '')
  const current = live && rows?.findLast(row => !row.canceled && row.starts <= now && row.ends && row.ends > now)
  const focus = () => {
    const pane = scroll.current
    if (!pane) return
    const card = pane.querySelector<HTMLElement>('.week-live') ?? pane.querySelector<HTMLElement>('.today .week-card') ??
      pane.querySelector<HTMLElement>('.week-card')
    const available = pane.clientWidth - (pane.querySelector('.week-scale > span')?.clientWidth ?? 0)
    pane.scrollLeft = card ? card.offsetLeft - Math.max(0, (available - card.clientWidth) / 2) : 0
  }
  useLayoutEffect(focus, [week, rows, current?.key])
  const change = (shift: number) => setSelected(dayOf(week, shift * 7))
  const start = new Date(week)
  const end = dayOf(week, 6)
  const axis = Array.from({ length: Math.ceil(layout.hours / 2) }, (_, step) => layout.start + step * 2)
  return <section class="week-guide" aria-label="Weekly schedule">
    {live && <h2><a href={channelHref(login)}>{name} is live!</a></h2>}
    <div class="week-controls">
      <button type="button" class="primary" onClick={() => { setSelected(undefined); focus() }}>Today</button>
      <button type="button" class="icon-button" title="Previous week" aria-label="Previous week" onClick={() => change(-1)}><ChevronLeft size={18} /></button>
      <button type="button" class="icon-button" title="Next week" aria-label="Next week" onClick={() => change(1)}><ChevronRight size={18} /></button>
      <label class="week-date" title="Go to date">
        <CalendarDays size={17} />
        <input type="date" aria-label="Go to date" value={dateInput(week)} onClick={event => {
          try { event.currentTarget.showPicker?.() } catch { /* The native date field still works in a frame. */ }
        }} onChange={event => {
          const date = Date.parse(event.currentTarget.value + 'T12:00:00')
          if (Number.isFinite(date)) setSelected(weekOf(date))
        }} />
      </label>
      <strong>{(start.getFullYear() === new Date(end).getFullYear() ? dateLabel : dateFull).format(start)} to {dateFull.format(end)}</strong>
      {id && !!rows?.length && <a href={'https://api.twitch.tv/helix/schedule/icalendar?broadcaster_id=' + id} target="_blank" rel="noreferrer">
        <CalendarPlus size={17} />Add to calendar
      </a>}
    </div>
    {result?.week !== week ? <p role="status">Loading schedule…</p> :
      !rows ? <p role="status">Couldn’t load the schedule. <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p> :
        !rows.length ? <p role="status">No broadcasts scheduled this week.</p> :
          <div class="week-scroll" ref={scroll} role="group" aria-label="Broadcast times" tabIndex={0}>
            <div class="week-grid" style={{ '--hours': layout.hours }}>
              <div class="week-scale">
                <span>{zone.formatToParts(start).find(part => part.type === 'timeZoneName')?.value}</span>
                <div class="week-track"><b>Local time</b>{axis.map(hour => <span key={hour} style={{ left: (hour - layout.start) / layout.hours * 100 + '%' }}>
                  {String(hour).padStart(2, '0')}:00
                </span>)}</div>
              </div>
              {layout.days.map(({ day, slots, lanes }) => <div key={day} class={'schedule-day' + (day === today ? ' today' : '')}>
                <time dateTime={dateInput(day)} aria-current={day === today ? 'date' : undefined}>
                  <b>{weekday.format(day)}</b>{dateLabel.format(day)}
                </time>
                <div class="week-track" style={{ '--lanes': lanes }}>
                  {slots.map(({ row, left, width, lane }) => {
                    const active = current === row && day === today
                    const saved = reminders.some(item => item.key === row.key)
                    const reminder = saved ? 'Reminder on' : 'Remind me'
                    const times = time.format(row.starts) + (row.ends ? ' to ' + time.format(row.ends) : '')
                    const style = { '--left': left * 100 + '%', '--width': width * 100 + '%', '--lane': lane }
                    if (active && row.ends) {
                      const progress = Math.floor(100 * (now - row.starts) / (row.ends - row.starts))
                      const details = [game || row.category,
                        !settings.hideCounts && live?.viewers && compactCount(live.viewers) + ' watching',
                        started <= now && clock((now - started) / 1000)].filter(Boolean).join(' · ')
                      return <a class="week-card week-live" key={row.key} href={channelHref(login)} style={style} title={row.title + ' · ' + times}>
                        <span class="week-progress" role="progressbar" aria-label="Scheduled time elapsed" aria-valuenow={progress}
                          style={{ width: progress + '%' }} />
                        <b>{title || row.title}</b><span>{details || times}</span><strong>Live now <small>{times}</small></strong>
                      </a>
                    }
                    return <div class="week-card" key={row.key} style={style} title={row.title + ' · ' + times}
                      data-past={row.ends && row.ends <= now || undefined} data-canceled={row.canceled || undefined}>
                      <b>{row.title}</b><span>{row.canceled ? 'Canceled' : row.category}</span>
                      <div><time dateTime={new Date(row.starts).toISOString()}>{times}</time>
                        {!row.canceled && row.starts > now && <button type="button" aria-label={reminder} title={reminder}
                          aria-pressed={saved} onClick={() => collection.toggleReminder({ ...row, name })}>
                          {saved ? <BellRing size={15} /> : <Bell size={15} />}
                        </button>}
                      </div>
                    </div>
                  })}
                </div>
              </div>)}
            </div>
          </div>}
  </section>
}
