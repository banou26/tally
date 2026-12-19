import { expect, it } from 'vite-plus/test'
import { bellState, parseSubscriptionState } from '../../src/relationship'
import { followingFromSelf, subscriptionFromSelf } from '../../src/chat/account'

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

it('parses opposing subscription signals from the modal without guessing mixed states', () => {
  expect(parseSubscriptionState({ hasManage: true, hasUpgradeNotice: false, hasUpdateCta: false, hasTier1Button: false })).toBe(true)
  expect(parseSubscriptionState({ hasManage: false, hasUpgradeNotice: true, hasUpdateCta: true, hasTier1Button: false })).toBe(true)
  expect(parseSubscriptionState({ hasManage: false, hasUpgradeNotice: false, hasUpdateCta: false, hasTier1Button: true })).toBe(false)
  expect(parseSubscriptionState({ hasManage: false, hasUpgradeNotice: false, hasUpdateCta: false, hasTier1Button: false })).toBeUndefined()
  expect(parseSubscriptionState({ hasManage: true, hasUpgradeNotice: false, hasUpdateCta: false, hasTier1Button: true })).toBeUndefined()
})

it('reads subscription status from Twitch self.subscriptionBenefit only when explicitly present', () => {
  expect(subscriptionFromSelf({ subscriptionBenefit: { id: 'sub-1' } })).toBe(true)
  expect(subscriptionFromSelf({ subscriptionBenefit: null })).toBe(false)
  expect(subscriptionFromSelf({ subscriptionBenefit: {} })).toBeUndefined()
  expect(subscriptionFromSelf({ subscriptionBenefit: { id: '' } })).toBeUndefined()
  expect(subscriptionFromSelf({})).toBeUndefined()
  expect(subscriptionFromSelf(undefined)).toBeUndefined()
})

it('reads follow status from Twitch self.follower only when explicitly present', () => {
  expect(followingFromSelf({ follower: { followedAt: '2025-04-15T12:19:07Z' } })).toBe(true)
  expect(followingFromSelf({ follower: null })).toBe(false)
  expect(followingFromSelf({ follower: {} })).toBeUndefined()
  expect(followingFromSelf({ follower: { followedAt: '' } })).toBeUndefined()
  expect(followingFromSelf({})).toBeUndefined()
  expect(followingFromSelf(undefined)).toBeUndefined()
})
