import { expect, test } from 'vitest'
import type { ChatViewer } from '../../../src/chat/account'
import { chatCommands, selectChatCommand } from '../../../src/chat/commands'
import type { Row } from '../../../src/chat/history'

const viewer: ChatViewer = {
  id: '42', login: 'me', channelID: '8', displayName: 'Me', color: '', mod: false, vip: false, restrictions: [], rules: [],
}
const moderator = { ...viewer, mod: true }
const first: Row = { id: 'one', text: 'Hi', login: 'river', displayName: 'River', userId: '11', first: false, color: '', emotes: [] }
const rows = [first, { ...first, id: 'two' }, { ...first, id: 'three', removed: true }, { ...first, id: 'four', shared: true }]
const select = (message: string) => selectChatCommand(message, rows, true, moderator)

test('only available commands appear in help and completion', () => {
  const guest = Object.fromEntries(chatCommands(false))
  const signed = Object.fromEntries(chatCommands(true))
  const mod = Object.fromEntries(chatCommands(true, true))
  expect(guest).toHaveProperty('/vips')
  expect(guest).not.toHaveProperty('/me')
  expect(signed).toHaveProperty('/me')
  expect(signed).not.toHaveProperty('/ban')
  expect(mod).toHaveProperty('/ban')
  expect(mod).not.toHaveProperty('/w')
  for (const cmd of Object.keys(mod)) {
    if (!(cmd in guest)) expect(typeof selectChatCommand(cmd, rows, false)).toBe('string')
    if (!(cmd in signed)) expect(typeof selectChatCommand(cmd, rows, true, viewer)).toBe('string')
  }
})

test('pin and delete use the requested visible message and enforce channel roles', () => {
  expect(select('/pin one')).toEqual({ kind: 'moderation', initial: { kind: 'pin' }, id: 'one' })
  expect(select('/delete two')).toEqual({ kind: 'delete', id: 'two' })
  expect(typeof selectChatCommand('/delete two', rows, true, viewer)).toBe('string')
  expect(selectChatCommand('/delete one', [{ ...first, userId: '42' }], true, viewer)).toEqual({ kind: 'delete', id: 'one' })
  for (const id of ['three', 'four', 'missing', 'one extra', '']) {
    expect(typeof select('/pin ' + id)).toBe('string')
    expect(typeof select('/delete ' + id)).toBe('string')
  }
})

test('moderation shortcuts prepare editable values for the latest local row without changing the reason', () => {
  expect(select('/TIMEOUT @River 2M No  spoilers')).toEqual({
    kind: 'moderation', id: 'two', initial: { kind: 'timeout', target: 'river', duration: 120, text: 'No  spoilers' },
  })
  expect(select('/timeout river')).toMatchObject({ initial: { duration: 600 } })
  expect(select('/timeout river 2w')).toMatchObject({ initial: { duration: 1_209_600 } })
  expect(select('/warn river Repeat')).toMatchObject({ initial: { kind: 'warn', target: 'river', text: 'Repeat' } })
  expect(select('/ban @River')).toMatchObject({ initial: { kind: 'ban', target: 'river' } })
  expect(select('/unban @River')).toMatchObject({ initial: { kind: 'unban', target: 'river' } })
  expect(select('/announce Hello there')).toMatchObject({ initial: { kind: 'announce', text: 'Hello there' } })
})

test('room mode presets use seconds for slow mode and minutes for followers', () => {
  for (const [command, kind, duration] of [
    ['/slow 15', 'slow', 15], ['/slow 2m', 'slow', 120], ['/slowoff', 'slow', 0],
    ['/followers', 'followers', 0], ['/followers 12', 'followers', 12], ['/followers 2h', 'followers', 120],
    ['/followers 3d', 'followers', 4320], ['/followersoff', 'followers', -1],
    ['/emoteonly', 'emotes', 1], ['/emoteonlyoff', 'emotes', 0],
  ] as const) expect(select(command)).toMatchObject({ kind: 'moderation', initial: { kind, duration } })
})

test('only moderators can prepare a shoutout or a colored announcement', () => {
  const commands = Object.fromEntries(chatCommands(true, true))
  expect(select('/SHOUTOUT @Other_12')).toMatchObject({ kind: 'moderation', initial: { kind: 'shoutout', target: 'other_12' } })
  expect(select('/shoutout river')).not.toHaveProperty('id')
  expect(commands).toHaveProperty('/shoutout')
  for (const color of ['primary', 'blue', 'green', 'orange', 'purple']) {
    const command = color === 'primary' ? '/announce' : '/announce' + color
    expect(commands).toHaveProperty(command)
    expect(select(command + ' Ask  us!')).toMatchObject({ initial: { kind: 'announce', color, text: 'Ask  us!' } })
    expect(typeof selectChatCommand(command + ' Ask', rows, true, viewer)).toBe('string')
  }
  for (const command of ['/shoutout', '/shoutout @@other', '/shoutout two names', '/shoutout /bad',
    '/announcegreen', '/announcered text', '/announceblueish text']) expect(typeof select(command)).toBe('string')
})

test('incomplete commands and invalid durations cannot become a different operation', () => {
  for (const command of ['/mod name', '/timeout', '/timeout @name 0 reason', '/timeout name 15d', '/timeout name -30',
    '/timeout name 1.5h', '/timeout name abc', '/unban name extra', '/ban @@name', '/warn name', '/announce',
    '/slow -1', '/slow 1', '/slow 1.5', '/followers 30s', '/followers 100d', '/followersoff 0', '/emoteonly off',
    '/mods extra', '/cheer 50', '/w name hello', '.ban name']) {
    expect(typeof select(command), command).toBe('string')
  }
})
