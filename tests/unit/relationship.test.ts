import { expect, it } from 'vite-plus/test'
import { balanceText, bellState } from '../../src/relationship'

it('recognizes each explicit notification label before using the icon', () => {
  const off = 'M21 15v2h-2.586'.padEnd(237, '0')
  expect(bellState('Always receive notifications', off)).toBe('always')
  expect(bellState('Receive personalized notifications', null)).toBe('personalized')
  expect(bellState('Only receive Go Live notifications', null)).toBe('live')
  expect(bellState('Turn notifications off', null)).toBe('off')
})

it('keeps unfamiliar or incomplete bell artwork unknown until the viewer opens the menu', () => {
  const bell = 'M3 17h18v-2a4.619 '
  expect(bellState('Notifications', bell.padEnd(119, '0'))).toBe('always')
  expect(bellState(null, bell.padEnd(245, '0'))).toBe('live')
  expect(bellState(null, 'M21 15v2h-2.586'.padEnd(237, '0'))).toBe('off')
  expect(bellState(null, 'M15 19a3 3'.padEnd(442, '0'))).toBe('personalized')
  for (const path of [null, bell, bell.padEnd(240, '0'), 'other'.padEnd(237, '0')]) {
    expect(bellState('Notifications', path)).toBeUndefined()
  }
})

it('shows only compact numeric balance labels from the chat area', () => {
  for (const label of ['0', '2.7K', '1,199', '46\u00a0500', '2,3M']) expect(balanceText(' ' + label + ' ')).toBe(label)
  for (const label of ['', 'Loading…', '42 / 100', '12 words', '2.7K\n3.1K', '123456789012345']) {
    expect(balanceText(label)).toBeUndefined()
  }
})
