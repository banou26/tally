import { expect, it } from 'vite-plus/test'
import { parseSubscriptionState } from '../../src/relationship'
import { followingFromSelf, subscriptionFromSelf } from '../../src/chat/account'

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
