import type { ChatMessage } from '../../../src/chat/irc'

import { expect, it } from 'vitest'

import { classify, defaults, nameColor } from '../../../src/chat/preferences'

const message: ChatMessage = {
  text: 'First hello [a-z] from me', first: true, id: '1',
  login: 'viewer', userId: '2', displayName: 'Viewer', color: '', emotes: [],
}

it('matches literal phrases and keeps blocked first messages out of highlights', () => {
  expect(classify(message, defaults)).toBe('normal')
  expect(classify(message, { ...defaults, first: true })).toBe('highlight')
  expect(classify(message, { ...defaults, highlight: ', , FIRST Hello, next' })).toBe('highlight')
  expect(classify(message, { ...defaults, highlight: ', , HELLO.+, next' })).toBe('normal')
  expect(classify(message, { ...defaults, first: true, highlight: 'hello', blocked: 'other, [A-Z]' })).toBe('hidden')
})

it('keeps valid optional colors and rejects arbitrary style values', () => {
  expect(nameColor('#ffeE33', true)).toBe('#ffeE33')
  expect(nameColor('#050008', false)).toBe('#050008')
  expect(nameColor('url(elsewhere)', false)).toBe(nameColor('', true))
})

it('raises dark and saturated names to 4.5:1 on normal, striped and highlighted chat rows', () => {
  const luminance = (hex: string) => hex.slice(1).match(/../g)!.reduce((sum, pair, index) => {
    const c = parseInt(pair, 16) / 255
    return sum + [0.2126, 0.7152, 0.0722][index]! * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  }, 0)
  for (const color of ['#000000', '#18191b', '#ee0000', '#0011ff', '#888888', '']) {
    const result = nameColor(color, true)
    expect(result).toMatch(/^#[\da-f]{6}$/i)
    for (const row of ['#18181b', '#1f1f22', '#302a3b']) {
      expect((luminance(result) + 0.05) / (luminance(row) + 0.05)).toBeGreaterThanOrEqual(4.5)
    }
  }
})
