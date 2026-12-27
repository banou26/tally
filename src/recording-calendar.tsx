import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { ChevronLeft, ChevronRight } from 'lucide-preact'
import { monthDays, type RecordingDay } from './recording-timeline'

const format = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC', calendar: 'gregory', numberingSystem: 'latn' })
const month = format({ year: 'numeric', month: 'long' })
const dayName = format({ dateStyle: 'full' })
const weekday = format({ weekday: 'short' })
const weekdays = Array.from({ length: 7 }, (_, i) => weekday.format(Date.UTC(2024, 0, 1 + i)))
const count = (n: number) => n + (n === 1 ? ' recording' : ' recordings')

/** Step through months with results, leaving loading and filters to the surrounding shelf. */
export const RecordingCalendar = <T,>({ days, cards }: {
  days: RecordingDay<T>[], cards: (rows: T[]) => ComponentChildren,
}) => {
  const [chosen, choose] = useState<string>()
  const byDate = new Map(days.map(day => [day.day, day]))
  const selected = byDate.get(chosen ?? days[0]!.day) ?? days[0]!
  const undated = byDate.get('')
  const dated = days.filter(group => group.day)
  const anchor = selected.day || dated[0]?.day
  const detail = <section class="recording-shelf calendar-results" data-day={selected.day || 'unknown'}>
    <div class="section-heading" aria-live="polite">
      <h2><bdi>{selected.label}</bdi></h2><span>{count(selected.entries.length)}</span>
    </div>
    {cards(selected.entries)}
  </section>
  if (!anchor) return detail
  const { start, offset, dates } = monthDays(anchor)
  const months = [...new Set(dated.map(group => group.day.slice(0, 7)))].sort()
  const index = months.indexOf(anchor.slice(0, 7))
  const move = (step: number) => {
    const match = dated.find(group => group.day.startsWith(months[index + step]!))
    if (match) choose(match.day)
  }
  return <div class="recording-calendar">
    <section class="calendar-picker" aria-label="Recording calendar">
      <div class="calendar-month">
        <button type="button" class="icon-button" aria-label="Previous month with recordings" disabled={index === 0}
          onClick={() => move(-1)}><ChevronLeft size={18} /></button>
        <strong aria-live="polite">{month.format(start)}</strong>
        <button type="button" class="icon-button" aria-label="Next month with recordings" disabled={index === months.length - 1}
          onClick={() => move(1)}><ChevronRight size={18} /></button>
      </div>
      <div class="calendar-days">
        {weekdays.map(name => <span aria-hidden="true">{name}</span>)}
        {dates.map(({ date, key }, i) => {
          const size = byDate.get(key)?.entries.length ?? 0
          return <button type="button" key={key} data-date={key} disabled={!size} aria-pressed={selected.day === key}
            style={i === 0 ? { gridColumnStart: offset + 1 } : undefined}
            aria-label={dayName.format(date) + ', ' + count(size)} onClick={() => choose(key)}>
            {i + 1}{size > 0 && <small>{size}</small>}
          </button>
        })}
      </div>
      {undated && <button type="button" class="undated" aria-pressed={selected === undated}
        onClick={() => choose('')}>{undated.label}<span>{undated.entries.length}</span></button>}
    </section>
    {detail}
  </div>
}
