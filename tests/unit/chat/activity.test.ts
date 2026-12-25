import { expect, test } from 'vitest'
import { addActivity, reconcileActivity, visibleActivity, type ActivityItem } from '../../../src/chat/activity'
import { defaults } from '../../../src/chat/preferences'

const cheer = (login: string) => ({
  id: login, login, displayName: login, userId: login, text: 'Cheer5 ' + login,
  color: '', emotes: [], bits: 5, first: false,
})

test('Activity respects muted and filtered messages without losing legitimate events outside the chat buffer', () => {
  const items = ['muted', 'via', 'deleted', 'blocked', 'older'].map(login => ({ at: 1, message: cheer(login) }))
  const rows = [{ ...cheer('via'), shared: true }, { ...cheer('deleted'), removed: true }]
  const prefs = { ...defaults, blocked: 'blocked', hideShared: true }
  const merged = reconcileActivity(items, rows)
  expect(visibleActivity(merged, prefs, new Set(['muted']))).toEqual([items[4]])
  expect(visibleActivity(merged, defaults, new Set())).toHaveLength(4)
  expect(reconcileActivity(merged, rows)).toBe(merged)
  expect(reconcileActivity(merged, [])).toBe(merged)
  expect(items[1]?.message).not.toHaveProperty('shared')
})

test('Activity keeps one copy of a replay and never exposes a hidden origin on a less specific copy', () => {
  const event = { type: 'message', message: { ...cheer('leaf'), shared: true } } as const
  const items = addActivity([], event, 2)
  const repeated = addActivity(items, { type: 'message', message: cheer('leaf') }, 3)
  expect(repeated).toEqual(items)
  const next = reconcileActivity(items, [cheer('leaf')])
  expect(visibleActivity(next, { ...defaults, hideShared: true }, new Set())).toEqual([])
})

test('a clear for a muted chatter does not announce their name or discard unrelated activity', () => {
  const first: ActivityItem = { at: 1, message: cheer('fern') }
  const muted = { at: 2, message: cheer('owl') }
  const after = addActivity([first, muted], { type: 'clear', login: 'owl' }, 3)
  expect(visibleActivity(after, defaults, new Set(['owl']))).toEqual([first])
  expect(visibleActivity(after, defaults, new Set())).toHaveLength(2)
})
