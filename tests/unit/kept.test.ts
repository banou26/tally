import { afterEach, expect, test, vi } from 'vitest'
import { atLastPlace, continueWatching, createCollection, type LibraryEntry } from '../../src/collection'
import { joinKept, present, readKept, type Kept } from '../../src/kept'
import { atPosition } from '../../src/watch-history'

const now = Date.UTC(2026, 11, 24, 12)
const recording: LibraryEntry = {
  target: { kind: 'video', id: '10', seconds: 33 }, title: 'The winter lake', thumbnail: 'https://pictures.test/10.jpg', progress: 33,
  channel: 'lake', name: 'Lake', game: 'Art', date: '2026-12-20T10:00:00Z', views: '120 views', chapters: [{ label: 'Shore', time: 5 }],
  avatar: 'https://pictures.test/lake.png', verified: true, verifiedAt: [0], duration: '1:40',
}
const video = (id: number, seconds = 40): LibraryEntry => ({ ...recording, target: { kind: 'video', id: String(id), seconds } })
const live = (id: string): LibraryEntry => ({ ...recording, target: { kind: 'live', id } })
/** Another tab or another day: only what is stored comes along. */
const reopened = (items: Kept) => {
  const state = createCollection()
  state.join(readKept(JSON.parse(JSON.stringify(items))))
  return state
}

afterEach(() => { vi.useRealTimers() })

test('everything the viewer saved is there on another day, without chapters, counts and pictures of the tab', () => {
  const state = createCollection()
  const starts = Date.now() + 60_000
  state.toggleSaved(recording)
  state.toggleSaved(live('lake'))
  state.remember(recording)
  state.dismiss(recording.target)
  state.toggleCategory({ slug: 'art', name: 'Art', cover: 'https://pictures.test/art.jpg', viewers: '1200', tags: ['Creative'] })
  state.toggleReminder({ key: 'lake/' + starts, login: 'lake', name: 'Lake', title: 'Painting', starts })
  for (const login of ['lake', 'mountain', 'shore']) state.togglePin(login)
  state.movePin('shore', -1)
  state.movePin('shore', -1)
  state.toggleHidden('fern')
  state.saveMoment({ label: 'A bird', entry: recording, time: 10, end: 12, image: 'data:image/jpeg;base64,AA' })
  state.saveMoment({ label: 'A live bird', entry: live('lake'), time: 10, source: Symbol() })
  state.setResume([{ ...video(20), title: 'From Twitch' }])
  expect(state.read().saved[1]).toMatchObject({ views: recording.views, chapters: recording.chapters })
  expect(state.read().moments.map(mark => mark.label)).toEqual(['A live bird', 'A bird'])

  const { views: _views, chapters: _chapters, progress, ...kept } = recording
  const start = { ...kept, target: { ...recording.target, seconds: 0 } }
  const later = reopened(state.kept()).read()
  expect(later.saved).toEqual([{ ...kept, target: { kind: 'live', id: 'lake' } }, start])
  expect(later.history).toEqual([{ ...kept, progress }])
  expect(later.dismissed).toEqual(['video/10'])
  expect(later.categories).toEqual([{ slug: 'art', name: 'Art', cover: 'https://pictures.test/art.jpg', viewers: '', tags: ['Creative'] }])
  expect(later.reminders).toEqual([{ key: 'lake/' + starts, login: 'lake', name: 'Lake', title: 'Painting', starts }])
  expect(later.pins).toEqual(['shore', 'lake', 'mountain'])
  expect(later.hidden).toEqual(['fern'])
  expect(later.moments).toEqual([{ id: state.read().moments[1]!.id, entry: start, label: 'A bird', time: 10, end: 12 }])
  expect(JSON.stringify(state.kept())).not.toMatch(/data:image|120 views|Shore|"1200"|From Twitch/)
})

test('two devices end with the same items, whichever joins the other, and the newest change of each item wins', () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const phone = createCollection()
  phone.togglePin('lake')
  phone.toggleSaved(recording)
  const laptop = reopened(phone.kept())
  vi.setSystemTime(now + 1000)
  phone.togglePin('mountain')
  phone.toggleSaved(recording)
  laptop.togglePin('shore')
  vi.setSystemTime(now + 2000)
  laptop.remember(video(20))
  const [mine, theirs] = [phone.kept(), laptop.kept()]
  expect(JSON.stringify(joinKept(mine, theirs))).toBe(JSON.stringify(joinKept(theirs, mine)))
  phone.join(theirs)
  laptop.join(mine)
  expect(phone.kept()).toEqual(laptop.kept())
  expect(phone.read()).toMatchObject({ saved: [], history: [{ target: { id: '20' } }] })
  expect([...phone.read().pins].sort()).toEqual(['lake', 'mountain', 'shore'])
  // The same millisecond on two devices still has one winner.
  const [one, other]: Kept[] = ['a', 'b'].map(value => ({ 'hide/fern': { at: 5, value } }))
  expect(joinKept(one!, other!)).toEqual(joinKept(other!, one!))
})

test('a change is newer than what it changes, also after a device whose clock runs ahead', () => {
  vi.useFakeTimers()
  vi.setSystemTime(now + 3_600_000)
  const ahead = createCollection()
  ahead.toggleSaved(recording)
  ahead.clearHistory()
  vi.setSystemTime(now)
  const state = reopened(ahead.kept())
  state.toggleSaved(recording)
  state.remember(recording)
  ahead.join(state.kept())
  expect(ahead.read()).toMatchObject({ saved: [], history: [{ target: { id: '10' } }] })
})

test('clearing the history reaches a device that still has it, and what plays afterwards stays', () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const phone = createCollection()
  phone.remember(recording)
  phone.toggleSaved(recording)
  const laptop = reopened(phone.kept())
  vi.setSystemTime(now + 1000)
  laptop.remember(video(20))
  vi.setSystemTime(now + 2000)
  phone.clearHistory()
  expect(phone.read().history).toEqual([])
  laptop.join(phone.kept())
  expect(laptop.read()).toMatchObject({ history: [], saved: [{ target: { id: '10' } }] })
  expect(JSON.stringify(laptop.kept())).not.toContain('history/')
  vi.setSystemTime(now + 3000)
  laptop.remember(video(30))
  phone.join(laptop.kept())
  expect(phone.read().history.map(entry => entry.target.id)).toEqual(['30'])
})

test('with the history off, new plays stay in this tab and the earlier ones where they were', () => {
  const state = createCollection()
  state.remember(video(10, 40))
  state.toggleKeepHistory()
  state.remember(video(10, 90))
  state.remember(video(20))
  expect(state.read().history.map(entry => entry.target)).toEqual([video(20), video(10, 90)].map(entry => entry.target))
  const later = reopened(state.kept())
  expect(later.read().keepHistory).toBe(false)
  expect(later.read().history.map(entry => entry.target)).toEqual([video(10, 40).target])
  state.removeHistory('video/10')
  expect(state.read().history.map(entry => entry.target.id)).toEqual(['20'])
  expect(reopened(state.kept()).read().history).toEqual([])
  for (const play of [video(20), video(30)]) {
    state.remember(play)
    state.clearHistory()
    expect(state.read().history).toEqual([])
  }
  state.toggleKeepHistory()
  state.remember(atPosition(video(10), 50, 100, false))
  expect(continueWatching(reopened(state.kept()).read())).toMatchObject([{ target: { seconds: 50 }, progress: 50 }])
})

test('with the history off a play changes nothing that is kept', () => {
  const state = createCollection()
  state.remember(video(10))
  state.dismiss(video(10).target)
  state.toggleKeepHistory()
  const kept = state.kept()
  state.remember(video(10, 60), true)
  expect(state.kept()).toBe(kept)
})

test('a date that Twitch only gives as "2 days ago" is a day, and in a language Tally cannot read it is none', () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const state = createCollection()
  for (const [id, date] of ['2 days ago', 'vor 2 Tagen', recording.date].entries()) state.toggleSaved({ ...video(id), date })
  vi.setSystemTime(now + 30 * 24 * 3_600_000)
  const [exact, unknown, relative] = reopened(state.kept()).read().saved.map(entry => entry.date)
  expect(new Date(relative!).toDateString()).toBe(new Date(2026, 11, 22).toDateString())
  expect(unknown).toBeUndefined()
  expect(exact).toBe(recording.date)
})

test('the newest 200 moments stay', () => {
  const state = createCollection()
  for (let time = 0; time < 205; time++) state.saveMoment({ label: 'Moment ' + time, entry: recording, time })
  expect(state.read().moments).toHaveLength(200)
  expect(state.read().moments[0]!.label).toBe('Moment 204')
})

test('a recording goes on where it was left, on Twitch too if the viewer got further there since', () => {
  const state = createCollection()
  const [early, further] = [atPosition(video(10), 10, 100, false), atPosition(video(10), 60, 100, false)]
  state.toggleSaved(video(10, 80))
  expect(atLastPlace(state.read().saved[0]!, state.read())).toMatchObject({ target: { seconds: 0 } })
  state.remember(early)
  state.setResume([further])
  // What plays in this tab is newer than what Twitch last said.
  expect(atLastPlace(video(10, 0), state.read())).toMatchObject({ target: { seconds: 10 }, progress: 10 })
  expect(continueWatching(state.read())).toMatchObject([{ target: { seconds: 10 } }])
  const later = reopened(state.kept())
  later.setResume([further])
  expect(atLastPlace(later.read().saved[0]!, later.read())).toMatchObject({ target: { seconds: 60 }, progress: 60 })
  expect(continueWatching(later.read())).toMatchObject([{ target: { seconds: 60 } }])
  later.setResume([atPosition(video(10), 5, 100, false)])
  expect(continueWatching(later.read())).toMatchObject([{ target: { seconds: 10 } }])
  // The list's own details stay, and a clip or a stream has no place.
  expect(atLastPlace({ ...video(10, 0), views: '7 views' }, later.read())).toMatchObject({ views: '7 views', target: { seconds: 10 } })
  for (const entry of [live('10'), video(11, 0)]) expect(atLastPlace(entry, later.read())).toBe(entry)
})

test('bookmarks that were removed do not push out the others', () => {
  const rows = (kind: string, count: number, item: { at: number, value?: true }) =>
    Object.fromEntries(Array.from({ length: count }, (_, id) => ['later/' + kind + '/' + id, item]))
  const next = joinKept(rows('video', 2000, { at: now, value: true }), rows('clip', 2010, { at: now + 1 }))
  expect(Object.keys(present(next))).toHaveLength(2000)
  expect(Object.keys(next)).toHaveLength(4000)
})

test('live channels do not push recordings out of the history, and past reminders go by themselves', () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const state = createCollection()
  const reminder = (starts: number) => ({ key: 'lake/' + starts, login: 'lake', name: 'Lake', title: 'Painting', starts })
  state.toggleReminder(reminder(now + 3_600_000))
  for (let i = 0; i < 120; i++) state.remember(video(1000 + i))
  for (let i = 0; i < 70; i++) state.remember(live('lake' + i))
  const { history } = state.read()
  expect(history).toHaveLength(150)
  expect(history.filter(entry => entry.target.kind === 'video').at(-1)?.target.id).toBe('1020')
  vi.setSystemTime(now + 20 * 3_600_000)
  expect(reopened(state.kept()).read().reminders).toHaveLength(1)
  vi.setSystemTime(now + 26 * 3_600_000)
  expect(reopened(state.kept()).read().reminders).toEqual([])
})

test('items of a newer version stay in the file, and damaged ones are not shown', () => {
  const items = {
    'pin/lake': { at: 5, value: 1 }, 'pin/fern': { at: 6, value: 'first' }, 'quilt/7': { at: 7, value: { color: 'blue' } },
    'later/video/10': { at: 8, value: { title: 'Lake', seconds: 12, thumbnail: 'javascript:alert(1)', rating: 5 } },
    'later/video/x': { at: 9, value: { title: 'No recording' } }, 'later/live/lake': { at: 10, value: 'Lake' },
    'moment/video/10/4': { at: 11, value: { label: 'No time', entry: { title: 'Lake' } } },
    noshelf: { at: 1, value: 1 }, 'hide/fern': { value: true }, 'hide/lake': 7,
  }
  const kept = readKept(JSON.parse(JSON.stringify(items)))
  expect(Object.keys(kept)).toEqual(['pin/lake', 'pin/fern', 'quilt/7', 'later/video/10', 'later/video/x', 'later/live/lake', 'moment/video/10/4'])
  const state = createCollection()
  state.join(kept)
  expect(state.read()).toMatchObject({ pins: ['lake'], hidden: [], moments: [] })
  expect(state.read().saved).toEqual([{ target: { kind: 'video', id: '10', seconds: 12 }, title: 'Lake', thumbnail: '' }])
  state.toggleHidden('mountain')
  expect(state.kept()).toMatchObject({ 'quilt/7': items['quilt/7'], 'later/video/10': items['later/video/10'] })
  for (const broken of [undefined, null, 'text', [], 5]) expect(readKept(broken)).toEqual({})
})

test('a change tells listeners once per shelf, and an update from elsewhere without news tells nobody', () => {
  const state = createCollection()
  state.toggleSaved(recording)
  const heard = vi.fn()
  state.subscribe(heard)
  const { saved, pins } = state.read()
  const kept = state.kept()
  state.join(JSON.parse(JSON.stringify(kept)))
  expect(heard).not.toHaveBeenCalled()
  expect(state.kept()).toBe(kept)
  state.remember(video(20))
  expect(heard).toHaveBeenCalledOnce()
  // A list that did not change stays the same one, so nothing that depends on it starts over.
  expect(state.read().saved).toBe(saved)
  expect(state.read().pins).toBe(pins)
})
