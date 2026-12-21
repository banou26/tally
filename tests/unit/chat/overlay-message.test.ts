import { expect, it } from 'vitest'
import type { Row } from '../../../src/chat/history'
import type { EmoteMap } from '../../../src/chat/emotes'
import { projectMessage } from '../../../src/chat/overlay-message'
import { overlayDefaults, overlayOptions, type OverlayOptions } from '../../../src/chat/overlay-options'

const emotes: EmoteMap = new Map([['Wave', { code: 'Wave', provider: '7TV', url: 'https://cdn.7tv.app/wave' }]])
const show = (text: string, options: Partial<OverlayOptions> = {}, partial: Partial<Row> = {}, afterCommand = false) =>
  projectMessage({ id: '1', login: 'river', displayName: 'River', userId: '5', color: '', first: false, text, emotes: [], ...partial },
    emotes, { ...overlayDefaults, ...options }, 'lake', afterCommand)

it('keeps only supported values, bounds ranges, and leaves missing settings at their defaults', () => {
  for (const value of [undefined, [], true, 7, 'x', { enabled: 1, maxWords: -2, slowModeMs: NaN,
    fontFamily: 'toString', opacity: Infinity, transparentBackground: 'false', emojiAnimation: 'shake', textAnimation: 'shatter' }]) {
    expect(overlayOptions(value)).toEqual(overlayDefaults)
  }
  expect(overlayOptions({ enabled: true, opacity: 0, transparentBackground: true, maxWords: 900, showAvatar: false, fontSizePx: 9,
    verticalPosition: 'bottom', horizontalAlign: 'left', slowModeMs: 8000, displayTimeSec: 82, author: 'private' }))
    .toEqual({ ...overlayDefaults, enabled: true, opacity: .2, transparentBackground: true, maxWords: 200, showBadges: false,
      verticalPosition: 'bottom', horizontalAlign: 'left', fontSizePx: 16, slowModeMs: 5000, displayTimeSec: 15 })
  expect(overlayOptions({ showAvatar: false, showBadges: true }).showBadges).toBe(true)
  expect(overlayOptions({ showBadges: false }).showBadges).toBe(false)
})

it('bounds the part of the picture reserved for messages and restores older preferences', () => {
  expect(overlayOptions({}).heightPercent).toBe(100)
  expect(overlayOptions({ heightPercent: -1 }).heightPercent).toBe(10)
  expect(overlayOptions({ heightPercent: 45 }).heightPercent).toBe(45)
  expect(overlayOptions({ heightPercent: 120 }).heightPercent).toBe(100)
  expect(overlayOptions({ heightPercent: '30%' }).heightPercent).toBe(100)
})

it('uses the preview-safe text and never brings earlier or removed content over the picture', () => {
  expect(show('old', {}, { earlier: true })).toBeUndefined()
  expect(show('deleted', {}, { removed: true })).toBeUndefined()
  expect(show('  ')).toBeUndefined()
  const text = '||secret Wave|| hello Kappa'
  const start = text.indexOf('Kappa')
  const message = show(text, {}, { emotes: [{ id: '25', start, end: start + 5 }] })
  expect(message?.tokens).toEqual(['[spoiler]', ' hello ', expect.objectContaining({ code: 'Kappa', provider: 'Twitch' })])
  expect(JSON.stringify(message)).not.toContain('secret')
})

it('recognizes Twitch and community emotes, Unicode sequences, and mixed text', () => {
  const emotes = [{ id: '25', start: 0, end: 5 }]
  for (const text of ['Kappa', 'Kappa Wave', 'Kappa 👋🏽 🌈', 'Kappa 🏳️‍🌈 🧑‍🚀 🇯🇵 1️⃣']) {
    expect(show(text, {}, { emotes })).toMatchObject({ emojiOnly: true, effect: 'burst', duration: 3000 })
  }
  expect(show('Wave', { emojiAnimation: 'shatter' })?.effect).toBe('shatter')
  expect(show('Wave hello 👍🏾')?.effect).toBe('scroll')
})

it('prioritizes questions, emphasis and exclamations, with manual overrides and reading time', () => {
  const options = { questionAnimation: 'shake', exclamationAnimation: 'fade', capsAnimation: 'none' } as const
  expect(show('REALLY?', options)?.effect).toBe('shake')
  expect(show('REALLY!', options)?.effect).toBe('none')
  expect(show('Woah!', options)?.effect).toBe('fade')
  expect(show('Really？', options)?.effect).toBe('shake')
  expect(show('Hi!', { ...options, styleByType: false, textAnimation: 'bounce' })?.effect).toBe('bounce')
  expect(show('Hi')?.duration).toBe(5280)
  expect(show('long '.repeat(100))?.duration).toBe(12_000)
  expect(show('👏', { displayTimeMode: 'manual', displayTimeSec: 13 })?.duration).toBe(13_000)
})

it('counts words without emotes, with a single word per link or handle', () => {
  const limit = { maxWords: 2 }
  expect(show('Hello @lake 🎉 Wave', limit)).toBeDefined()
  expect(show('https://twitch.tv/user/something @lake', limit)).toBeDefined()
  expect(show('go watch this', limit)).toBeUndefined()
  expect(show('今夜の放送を楽しみにしています', limit)).toBeUndefined()
  expect(show('1 2 3', { maxWords: null })).toBeDefined()
})

it('keeps broadcaster mentions, URLs and email addresses while hiding viewer conversations', () => {
  const options = { hideViewerMentions: true }
  for (const text of ['@LaKe hi', '@sky @Lake how are you?', 'hello@example.org', 'https://example.org/@sky']) {
    expect(show(text, options)).toBeDefined()
  }
  for (const text of ['@lake2 hi', 'hey @fern!', '＠sky']) expect(show(text, options)).toBeUndefined()
})

it('can hide all bot posts without changing command filters or treating a host as a bot', () => {
  const options = { hideBots: true }
  expect(show('Welcome', options, { login: 'nightbot' })).toBeUndefined()
  expect(show('Announcement', options, { badges: [{ set: 'bot', version: '1' }] })).toBeUndefined()
  expect(show('Good morning', options, { login: 'nightbot', badges: [{ set: 'broadcaster', version: '1' }] })).toBeDefined()
  expect(show('Welcome', options, { badges: [{ set: 'moderator', version: '1' }] })).toBeDefined()
})

it('hides command replies from bots without hiding moderators, greetings or notices', () => {
  const options = { hideBotReplies: true }
  const bot = { login: 'nightbot' }
  expect(show('Song name', options, bot, true)).toBeUndefined()
  expect(show('@fern -> 15 hours', options, bot)).toBeUndefined()
  expect(show('Song name', options, bot)).toBeDefined()
  expect(show('Song name', options, { badges: [{ set: 'moderator', version: '1' }] }, true)).toBeDefined()
  expect(show('Hey there', options, { ...bot, badges: [{ set: 'broadcaster', version: '1' }] }, true)).toBeDefined()
  for (const text of ['Reminder: stay hydrated', 'Welcome to the stream', '@fern -> Be nice [warning]']) {
    expect(show(text, options, bot, true)).toBeDefined()
  }
})
