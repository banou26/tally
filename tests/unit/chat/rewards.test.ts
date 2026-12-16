import { parse } from '@0no-co/graphql.web'
import { expect, test, vi } from 'vitest'
import type { ChatAccount, ChatViewer } from '../../../src/chat/account'
import { readRewards, redeemReward } from '../../../src/chat/rewards'

const viewer: ChatViewer = {
  id: '1', channelID: '2', login: 'river', displayName: 'River', color: '', rules: [], restrictions: [], mod: false, vip: false,
}
const custom = {
  id: 'custom', cost: 100, title: 'Request a song', prompt: 'Title?', pricingType: 'POINTS', bitsCost: 0,
  isEnabled: true, isInStock: true, isPaused: false, isUserInputRequired: true, isSubOnly: false,
}
const automatic = {
  id: 'auto', type: 'SEND_HIGHLIGHTED_MESSAGE', cost: null, defaultCost: 50, pricingType: 'POINTS',
  isEnabled: true, isInStock: true, isHiddenForSubs: false,
}
const always = () => true
const fixture = () => {
  const wallet = { balance: 200, availableClaim: { id: 'claim' } }
  const settings = { isEnabled: true, name: 'Stars', customRewards: [{ ...custom }], automaticRewards: [{ ...automatic }] }
  const channel = { id: '2', self: { communityPoints: wallet }, communityPointsSettings: settings }
  const data = { currentUser: { id: '1' }, user: { id: '2', channel, self: { subscriptionBenefit: null } } }
  const query = vi.fn(async (operation: string, variables: unknown) => {
    expect(parse(operation).definitions).toHaveLength(1)
    expect(variables).toEqual({ channelID: viewer.channelID })
    return data
  })
  const write = vi.fn<(input: unknown) => Promise<unknown>>()
  const permissions = { viewer, granted: always }
  const change = async (_: string, operation: string, variables: unknown, valid: (user: ChatViewer) => boolean,
    afterGrant?: () => Promise<void>) => {
    expect(parse(operation).definitions).toHaveLength(1)
    permissions.granted()
    await afterGrant?.()
    if (!valid(permissions.viewer)) throw Error('Canceled')
    return write(variables)
  }
  const account = { query, change } as unknown as ChatAccount
  return { account, query, write, permissions, data, channel, wallet, settings }
}

test('only points are listed and unsupported rewards never spend anything', async () => {
  const { account, settings, write } = fixture()
  settings.customRewards.push({ ...custom, pricingType: 'BITS' }, { ...custom, bitsCost: 5 }, { ...custom, isEnabled: false })
  settings.automaticRewards.push({ ...automatic, pricingType: 'BITS' }, { ...automatic, id: 'other', type: 'UNRECOGNIZED_TYPE' })
  const list = await readRewards(account, viewer)
  expect(list).toMatchObject({ balance: 200, name: 'Stars' })
  expect(list.items.map(item => item.kind)).toEqual(['claim', 'custom', 'highlight', 'unsupported'])
  expect(list.items[3]?.blocked).toBe('Not supported')
  await expect(redeemReward(account, viewer, list.items[3]!, '', always)).rejects.toThrow()
  expect(write).not.toHaveBeenCalled()
})

test('custom rewards recheck the offer and submit exactly the reviewed price, title, prompt and text', async () => {
  const { account, query, write } = fixture()
  const { items } = await readRewards(account, viewer)
  write.mockResolvedValue({ redeemCommunityPointsCustomReward: { error: null } })
  await expect(redeemReward(account, viewer, items[1]!, 'Morning', always)).resolves.toBeUndefined()
  expect(query).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenCalledExactlyOnceWith({ input: {
    channelID: '2', rewardID: 'custom', cost: 100, pricingType: 'POINTS', title: 'Request a song',
    prompt: 'Title?', textInput: 'Morning', transactionID: expect.stringMatching(/^[a-f0-9]{32}$/),
  } })
})

test('claim and highlight use their own responses, including a zero balance', async () => {
  const { account, write } = fixture()
  const { items } = await readRewards(account, viewer)
  write.mockResolvedValueOnce({ claimCommunityPoints: { error: null, currentPoints: 250, claim: { id: 'claim' } } })
  expect(await redeemReward(account, viewer, items[0]!, '', always)).toBe(250)
  expect(write).toHaveBeenCalledExactlyOnceWith({ input: { channelID: '2', claimID: 'claim' } })
  write.mockResolvedValueOnce({ sendHighlightedChatMessage: { error: null, balance: 0 } })
  expect(await redeemReward(account, viewer, items[2]!, 'Hello', always)).toBe(0)
  expect(write).toHaveBeenLastCalledWith({ input: {
    channelID: '2', cost: 50, message: 'Hello', transactionID: expect.stringMatching(/^[a-f0-9]{32}$/),
  } })
})

test('closed panels, changed identities, expired claims and insufficient balances cancel before writing', async () => {
  const { account, write, permissions, data, channel, wallet } = fixture()
  const { items } = await readRewards(account, viewer)
  const send = () => redeemReward(account, viewer, items[1]!, 'Morning', always)
  await expect(redeemReward(account, viewer, items[1]!, 'Morning', () => false)).rejects.toThrow()
  permissions.viewer = { ...viewer, rules: ['New rule'] }
  await expect(send()).rejects.toThrow()
  permissions.viewer = viewer
  wallet.availableClaim.id = 'other'
  await expect(redeemReward(account, viewer, items[0]!, '', always)).rejects.toThrow()
  wallet.balance = 99
  await expect(send()).rejects.toThrow()
  wallet.balance = 200
  channel.id = '99'
  await expect(send()).rejects.toThrow()
  channel.id = '2'
  data.currentUser.id = '99'
  await expect(send()).rejects.toThrow()
  expect(write).not.toHaveBeenCalled()
})

test('changed terms or availability require a new review even when the viewer can still afford the reward', async () => {
  const { account, settings, write } = fixture()
  const { items } = await readRewards(account, viewer)
  for (const change of [
    { title: 'Other' }, { prompt: 'Different' }, { cost: 101 }, { isPaused: true }, { isInStock: false },
    { isSubOnly: true }, { cooldownExpiresAt: '2099-01-01T00:00:00Z' }, { pricingType: 'BITS' }, { isUserInputRequired: false },
  ]) {
    settings.customRewards[0] = { ...custom, ...change }
    await expect(redeemReward(account, viewer, items[1]!, 'Morning', always)).rejects.toThrow()
  }
  expect(write).not.toHaveBeenCalled()
})

test('a grant that arrives after the price changes cannot spend the old or the new amount', async () => {
  const { account, settings, permissions, write } = fixture()
  const { items } = await readRewards(account, viewer)
  permissions.granted = () => {
    settings.customRewards[0]!.cost = 120
    return true
  }
  await expect(redeemReward(account, viewer, items[1]!, 'Hello', always)).rejects.toThrow('Reward changed')
  expect(write).not.toHaveBeenCalled()
})

test('invalid drafts are blocked and an uncertain submission is never retried', async () => {
  const { account, write, permissions } = fixture()
  const { items } = await readRewards(account, viewer)
  for (const text of ['', ' ', 'a\nb', 'x'.repeat(501)]) {
    await expect(redeemReward(account, viewer, items[2]!, text, always)).rejects.toThrow()
  }
  let open = true
  permissions.granted = () => open = false
  await expect(redeemReward(account, viewer, items[2]!, 'Hello', () => open)).rejects.toThrow()
  expect(write).not.toHaveBeenCalled()
  permissions.granted = always
  write.mockRejectedValueOnce(Error('Offline'))
  await expect(redeemReward(account, viewer, items[2]!, 'Hello', always)).rejects.toThrow('Offline')
  expect(write).toHaveBeenCalledTimes(1)
})

test('a reward without a message ignores untrusted images and requires an empty response', async () => {
  const { account, settings, write } = fixture()
  const image = 'https://static-cdn.jtvnw.net/custom-reward-images/default-2.png'
  Object.assign(settings.customRewards[0]!, {
    isUserInputRequired: false, prompt: null, image: { url2x: 'https://example.org/unsafe.png', url: image + '?track' },
    defaultImage: { url2x: image },
  })
  const item = (await readRewards(account, viewer)).items[1]!
  expect(item.image).toBe(image)
  await expect(redeemReward(account, viewer, item, 'Unexpected', always)).rejects.toThrow()
  expect(write).not.toHaveBeenCalled()
  write.mockResolvedValue({ redeemCommunityPointsCustomReward: { error: null } })
  await redeemReward(account, viewer, item, '', always)
  expect(write).toHaveBeenCalledExactlyOnceWith({ input: expect.objectContaining({ textInput: '', prompt: '' }) })
})

test('a refusal, a missing acknowledgement or a different bonus ID never reports success', async () => {
  const { account, write } = fixture()
  const { items } = await readRewards(account, viewer)
  write.mockResolvedValueOnce({ claimCommunityPoints: { error: null, claim: { id: 'other' }, currentPoints: 500 } })
  await expect(redeemReward(account, viewer, items[0]!, '', always)).rejects.toThrow('Bonus unconfirmed')
  write.mockResolvedValueOnce({ redeemCommunityPointsCustomReward: {} })
  await expect(redeemReward(account, viewer, items[1]!, 'Hello', always)).rejects.toThrow('Could not confirm')
  write.mockResolvedValueOnce({ sendHighlightedChatMessage: { error: { code: 'PRIVATE_DETAIL' }, balance: 50 } })
  await expect(redeemReward(account, viewer, items[2]!, 'Hello', always)).rejects.toThrow('Reward unavailable')
  expect(write).toHaveBeenCalledTimes(3)
})

test('an available emote must be chosen explicitly and remain unlockable after review', async () => {
  const { account, write, settings } = fixture()
  settings.automaticRewards[0]!.type = 'CHOSEN_SUB_EMOTE_UNLOCK'
  const variant = { isUnlockable: true, emote: { id: '27', token: 'Smile' } }
  Object.assign(settings, { emoteVariants: [variant, { ...variant, isUnlockable: false, emote: { id: '19', token: 'Other' } }] })
  const selected = (await readRewards(account, viewer)).items[2]!
  expect(selected.choices).toEqual([variant.emote])
  await expect(redeemReward(account, viewer, selected, '', always)).rejects.toThrow('Emote unavailable.')
  variant.isUnlockable = false
  await expect(redeemReward(account, viewer, selected, '', always, variant.emote)).rejects.toThrow()
  expect(write).not.toHaveBeenCalled()
  variant.isUnlockable = true
  write.mockResolvedValueOnce({ unlockChosenSubscriberEmote: { balance: 150, error: null } })
  expect(await redeemReward(account, viewer, selected, '', always, variant.emote)).toBe(150)
  expect(write).toHaveBeenCalledExactlyOnceWith({ input: expect.objectContaining({ emoteID: '27', channelID: '2', cost: 50 }) })
})

test('a one-message reward is only offered in subscriber mode and respects all other restrictions', async () => {
  const { account, write, settings, data, permissions } = fixture()
  settings.automaticRewards[0]!.type = 'SINGLE_MESSAGE_BYPASS_SUB_MODE'
  expect((await readRewards(account, viewer)).items).toHaveLength(2)
  Object.assign(data.user, { chatSettings: { isSubscribersOnlyModeEnabled: true } })
  const selected = (await readRewards(account, viewer)).items[2]!
  permissions.viewer = { ...viewer, restrictions: ['SUBS_ONLY', 'USER_TIMED_OUT'] }
  await expect(redeemReward(account, viewer, selected, 'Hello', always)).rejects.toThrow('timed out')
  expect(write).not.toHaveBeenCalled()
  permissions.viewer = { ...viewer, restrictions: ['SUBS_ONLY'] }
  write.mockResolvedValue({ sendChatMessageThroughSubscriberMode: { balance: 150, error: null } })
  expect(await redeemReward(account, viewer, selected, 'Hello', always)).toBe(150)
  expect(write).toHaveBeenCalledExactlyOnceWith({ input: expect.objectContaining({ message: 'Hello', channelID: '2', cost: 50 }) })
})

test('a lifted restriction allows a deliberate reward message even when the original chat snapshot is stale', async () => {
  const { account, write } = fixture()
  const cached = { ...viewer, restrictions: ['FOLLOWERS_ONLY'] }
  const { items } = await readRewards(account, cached)
  write.mockResolvedValueOnce({ sendHighlightedChatMessage: { error: null, balance: 150 } })
  expect(await redeemReward(account, cached, items[2]!, 'Hello', always)).toBe(150)
  expect(write).toHaveBeenCalledExactlyOnceWith({ input: expect.objectContaining({ message: 'Hello', cost: 50 }) })
})

test('new restrictions, warnings, rules and changed identities still stop reward messages after permission', async () => {
  const { account, write, permissions } = fixture()
  const { items } = await readRewards(account, viewer)
  for (const patch of [
    { restrictions: ['FOLLOWERS_ONLY'] }, { warning: { id: '1', text: 'Review' } },
    { timeout: Date.now() + 60_000 }, { rules: ['New rules'] }, { id: 'other' }, { channelID: 'other' },
  ]) {
    permissions.viewer = { ...viewer, ...patch }
    await expect(redeemReward(account, viewer, items[1]!, 'Morning', always)).rejects.toThrow()
  }
  expect(write).not.toHaveBeenCalled()
})

test.each([
  ['CHOSEN_SUB_EMOTE_UNLOCK', 'unlockChosenSubscriberEmote'],
  ['CHOSEN_MODIFIED_SUB_EMOTE_UNLOCK', 'unlockChosenModifiedSubscriberEmote'],
  ['RANDOM_SUB_EMOTE_UNLOCK', 'unlockRandomSubscriberEmote'],
])('only confirmed %s redemptions invalidate the emote picker', async (kind, operation) => {
  const { account, write, settings } = fixture()
  settings.automaticRewards[0]!.type = kind
  const variant = { isUnlockable: true, emote: { id: '27', token: 'Smile' },
    modifications: [{ emote: { id: '28', token: 'SmileFlip' } }] }
  Object.assign(settings, { emoteVariants: [variant] })
  const reward = (await readRewards(account, viewer)).items[2]!
  const onEmotesChanged = vi.fn()
  const confirm = () => redeemReward(account, viewer, reward, '', always, reward.choices?.[0], { onEmotesChanged })
  write.mockResolvedValueOnce({ [operation]: { balance: 0, error: { code: 'DENIED' } } })
  await expect(confirm()).rejects.toThrow()
  write.mockResolvedValueOnce({ [operation]: { error: null } })
  await expect(confirm()).rejects.toThrow()
  expect(onEmotesChanged).not.toHaveBeenCalled()
  write.mockResolvedValueOnce({ [operation]: { balance: 0, error: null } })
  expect(await confirm()).toBe(0)
  expect(onEmotesChanged).toHaveBeenCalledTimes(1)
})
