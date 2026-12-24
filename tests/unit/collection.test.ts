import { describe, expect, test } from 'vitest'
import { continueWatching, createCollection, type LibraryEntry, type SavedMoment } from '../../src/collection'
import { parseVideoDetails } from '../../src/catalog'
import { sectionOf } from '../../src/sections'
import { fromRoute } from '../../src/routes'
import { dayOf, parseSchedule, weekLayout, weekOf } from '../../src/schedule'
import { atPosition, resolveMoment } from '../../src/watch-history'
import { programClock } from '../../src/player/program'

const recording: LibraryEntry = {
  target: { kind: 'video', id: '10', seconds: 33 }, title: 'The winter lake', thumbnail: '', progress: 33,
}
const live: LibraryEntry = { ...recording, target: { kind: 'live', id: 'lake' } }
const clip: LibraryEntry = { ...recording, target: { kind: 'clip', id: '10' } }

describe('Personal destinations', () => {
  test('excludes private views from public room navigation and rejects unknown paths', () => {
    expect(sectionOf('#/channel/lake')).toEqual({ kind: 'creator', login: 'lake', tab: 'home' })
    expect(sectionOf('#/channel/lake/clips')).toEqual({ kind: 'creator', login: 'lake', tab: 'clips' })
    expect(sectionOf('#/library')).toEqual({ kind: 'library', tab: 'continue' })
    expect(sectionOf('#/library/moments')).toEqual({ kind: 'library', tab: 'moments' })
    for (const hash of ['#/library/history', '#/channel/lake/schedule']) expect(fromRoute(hash)).toBeUndefined()
    for (const hash of ['#/library/nope', '#/library/later?t=1', '#/channel/me/other', '#/channel/login',
      '#/channel/https://example.test', '#/channel/lake/constructor', '#/channel/%2f', '#/library/constructor']) {
      expect(sectionOf(hash)).toBeUndefined()
    }
  })

  test('a hidden channel loses its pin, and pins keep their personal order', () => {
    const state = createCollection()
    state.togglePin('lake')
    state.togglePin('mountain')
    state.movePin('mountain', -1)
    state.movePin('mountain', -1)
    expect(state.read().pins).toEqual(['mountain', 'lake'])
    state.toggleHidden('mountain')
    expect(state.read().pins).toEqual(['lake'])
    expect(state.read().hidden).toEqual(['mountain'])
    state.togglePin('mountain')
    expect(state.read().hidden).toEqual([])
    expect(state.read().pins).toEqual(['lake', 'mountain'])
  })

  test('a dismissed recording stays in History, and only new playback restores it', () => {
    const state = createCollection()
    state.setResume([recording])
    const viewed = atPosition(recording, 51.7, 100, false)
    state.remember(viewed)
    expect(continueWatching(state.read())).toEqual([viewed])
    state.dismiss(recording.target)
    state.remember(atPosition(viewed, 54.5, 100, false))
    expect(continueWatching(state.read())).toEqual([])
    expect(state.read().history[0]).toMatchObject({ progress: 54, target: { seconds: 54 } })
    state.remember(viewed, true)
    expect(continueWatching(state.read())).toEqual([viewed])
    state.remember(atPosition(recording, 99.8, 100, true))
    expect(continueWatching(state.read())).toEqual([])
    expect(state.read().history[0]).toMatchObject({ progress: 100, target: { seconds: 0 } })
    expect(atPosition(live, 145, Infinity, false)).toEqual(live)
    expect(atPosition(clip, 145, 180, false)).toEqual(clip)
    expect(atPosition(recording, NaN, 10, false)).toEqual(recording)
  })

  test('keys include media kind, ignore seek time, and another library replaces all of it but the settings', () => {
    const state = createCollection()
    for (const entry of [recording, clip, live]) state.toggleSaved(entry)
    state.toggleSaved(atPosition(recording, 40, 50, false))
    expect(state.read().saved.map(entry => entry.target)).toEqual([live.target, clip.target])
    const starts = Date.now() + 60_000
    state.toggleReminder({ key: 'lake/' + starts, login: 'lake', name: 'Lake', title: 'Painting', starts })
    state.configure({ compact: true })
    state.setResume([recording])
    state.toggleCategory({ slug: 'art', name: 'Art', tags: [], viewers: '', cover: '' })
    state.saveMoment({ label: 'A bird', entry: recording, time: 10 })
    for (const [time, end] of [[-1, 20], [NaN, 0], [10, 10], [0, Infinity]]) {
      expect(state.saveMoment({ label: 'Rejected', entry: recording, time: time!, end })).toBeUndefined()
    }
    expect(state.read().moments).toHaveLength(1)
    state.togglePin('lake')
    state.toggleHidden('fern')
    state.remember(recording)
    expect(state.read()).toMatchObject({ pins: ['lake'], hidden: ['fern'], history: [recording], reminders: [{ login: 'lake' }] })
    state.replace({})
    expect(state.read()).toMatchObject({ pins: [], hidden: [], categories: [], resume: [recording], moments: [],
      settings: { compact: true }, saved: [], history: [], dismissed: [], reminders: [] })
  })

  test('a reminder that is due goes once its stream plays', () => {
    const state = createCollection()
    const [due, next] = [Date.now() - 60_000, Date.now() + 60_000]
    for (const [login, starts] of [['lake', due], ['lake', next], ['fern', due]] as const) {
      state.toggleReminder({ key: login + '/' + starts, login, name: login, title: 'Painting', starts })
    }
    const keys = () => state.read().reminders.map(item => item.key).sort()
    state.remember(recording)
    expect(keys()).toHaveLength(3)
    state.remember(live)
    expect(keys()).toEqual(['fern/' + due, 'lake/' + next])
  })

  test('only true broadcast times can move a saved selection to a different player', () => {
    const source = Symbol()
    const mark: SavedMoment = { entry: live, label: 'Evening', time: 20, end: 25, source, id: 'live/lake/1' }
    const range = { start: 10, end: 36 }
    const program = programClock(() => [{ start: 10, end: 49, programDateTime: 1010000 }], () => range)
    const stream = { live: true, window: () => range, program }
    const video = { currentTime: 30, readyState: 3, seekable: { length: 1, start: () => 10, end: () => 49 } } as unknown as HTMLVideoElement
    expect(resolveMoment(mark, source, video, stream)).toEqual(mark)
    expect(resolveMoment(mark, Symbol(), video, stream)).toBeUndefined()
    expect(resolveMoment({ ...mark, broadcast: 1024 }, Symbol(), video, stream)).toMatchObject({ time: 24, end: 29 })
    expect(resolveMoment({ ...mark, broadcast: 1032 }, Symbol(), video, stream)).toBeUndefined()
    expect(resolveMoment({ ...mark, broadcast: 1037, end: undefined }, source, video, stream)).toBeUndefined()
    range.start = 23
    expect(resolveMoment(mark, source, video, stream)).toBeUndefined()
  })
})

test('sort and deduplicate named chapters, dropping invalid or unlabelled offsets', () => {
  const nodes = [
    { positionMilliseconds: 17000, description: 'Shore' },
    { positionMilliseconds: 0, details: { game: { displayName: 'Art' } } },
    { positionMilliseconds: 17000, description: 'Duplicate' },
    { positionMilliseconds: 4000, description: '  ' },
    { positionMilliseconds: -1, description: 'Invalid' },
    { positionMilliseconds: 20000, description: 'Past the end' },
  ]
  const video = { id: '200', lengthSeconds: 20, moments: { edges: nodes.map(node => ({ node })) } }
  expect(parseVideoDetails({ video })?.chapters).toEqual([{ time: 0, label: 'Art' }, { time: 17, label: 'Shore' }])
  expect(parseVideoDetails({ video: { id: '201' } })?.chapters).toBeUndefined()
})

test('show only named upcoming broadcasts from the requested channel', () => {
  const date = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString()
  const segment = (start: number) => ({ title: 'Painting', startAt: date(start), endAt: date(start + 1) })
  const segments = [segment(4), segment(2), segment(4), segment(1), { title: 'Unknown' },
    { ...segment(3), title: ' ' }, { ...segment(5), endAt: date(2) }]
  const data = { user: { login: 'Lake', channel: { schedule: { segments } } } }
  const now = Date.parse(date(1))
  expect(parseSchedule(data, 'fern', 'Fern', now)).toEqual([])
  expect(parseSchedule(data, 'lake', 'Lake', now).map(row => row.key)).toEqual([2, 4].map(day => 'lake/' + Date.parse(date(day))))
})

test('skip canceled streams and schedule interruptions when offering reminders', () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 11, 21, hour)).toISOString()
  const segments = [8, 10, 12, 14].map(hour => ({
    title: 'Show ' + hour, startAt: at(hour), endAt: at(hour + 2), isCancelled: hour === 10,
  }))
  const schedule = { segments, interruption: { startAt: at(12), endAt: at(14) } }
  const data = { user: { login: 'studio', channel: { schedule } } }
  expect(parseSchedule(data, 'studio', 'Studio', Date.parse(at(9))).map(row => row.title)).toEqual(['Show 14'])
})

test('weekly calendar clips overnight slots at local midnight and separates overlapping short shows', () => {
  const at = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
  const week = weekOf(at(27, 23, 59))
  expect(week).toBe(at(21))
  expect(dayOf(week, 14)).toBe(at(35))
  const event = (starts: number, ends: number) => ({
    name: 'Lake', login: 'lake', title: 'Brushes', key: 'lake/' + starts, starts, ends, canceled: false,
  })
  const overnight = event(at(21, 23), at(22, 1))
  const layout = weekLayout(week, [
    event(at(20, 22), at(21)), event(at(21, 10), at(21, 10, 5)), event(at(21, 10, 5), at(21, 11)),
    overnight, event(at(28), at(28, 1)),
  ])
  expect(layout.days.map(day => day.slots.length)).toEqual([3, 1, 0, 0, 0, 0, 0])
  expect(layout.days[0]?.lanes).toBe(2)
  expect(layout.days[0]?.slots[2]?.row).toBe(overnight)
  expect(layout.days[1]?.slots[0]?.row).toBe(overnight)
  for (const { slots } of layout.days) for (const slot of slots) {
    expect(slot.left).toBeGreaterThanOrEqual(0)
    expect(slot.left + slot.width).toBeLessThanOrEqual(1)
  }
})
