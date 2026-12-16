import { test, expect, type Page } from '@playwright/test'
import { button, open, writes } from './chat-fixture'

const room = async (page: Page, restrictions: string[] = []) => {
  const { draft } = await open(page, { restrictions })
  await draft.fill('Keep my draft')
  await page.evaluate(() => {
    let unlocked = false
    const snow = { id: '123', token: 'Snow' }
    const price = { cost: 500, isEnabled: true, isInStock: true, pricingType: 'POINTS' }
    Reflect.get(window, 'accountOptions').chat.handle = async (name: string) => {
      if (name === 'TallyRewards') return {
        currentUser: { id: '42' }, user: { id: '1', channel: { id: '1',
          self: { communityPoints: { balance: 4100 } },
          communityPointsSettings: { isEnabled: true, customRewards: [], automaticRewards: [
            { ...price, id: 'gift', type: 'CHOSEN_SUB_EMOTE_UNLOCK' },
            { ...price, id: 'highlight', type: 'SEND_HIGHLIGHTED_MESSAGE', cost: Reflect.get(window, 'offerCost') ?? price.cost },
          ], emoteVariants: [{ isUnlockable: true, emote: snow }] },
        } },
      }
      if (name === 'TallyEmotes') {
        const emotes = [{ id: '78', token: 'Sunrise' }]
        if (unlocked) emotes.push(snow)
        else if (Reflect.get(window, 'holdUnlock')) await new Promise(resolve => Reflect.set(window, 'finishOldEmotes', resolve))
        return { currentUser: { id: '42' }, channel: { id: '1', self: { availableEmoteSetsPaginated: {
          edges: [{ node: { emotes } }], pageInfo: { hasNextPage: false },
        } } } }
      }
      if (name === 'TallyUnlockChosenSubscriberEmote') {
        if (Reflect.get(window, 'holdUnlock')) await new Promise(resolve => Reflect.set(window, 'finishUnlock', resolve))
        unlocked = true
        return { unlockChosenSubscriberEmote: { balance: 3600, error: null } }
      }
      if (name === 'TallySendHighlightedChatMessage') return { sendHighlightedChatMessage: { balance: 3600, error: null } }
    }
  })
  const panel = page.getByRole('dialog', { name: 'Channel Points' })
  const close = () => panel.getByRole('button', { name: 'Close', exact: true }).click()
  const unlock = async () => {
    await button(page, 'Channel Points balance').click()
    await panel.getByRole('button', { name: /Unlock an emote/ }).click()
    await button(page, 'Snow').click()
    expect(await writes(page)).toEqual([])
    await button(page, 'Redeem for 500 points').click()
  }
  const reads = () => page.evaluate(() => Reflect.get(window, 'chatOperations')
    .filter((op: { name: string }) => op.name === 'TallyEmotes').length)
  return { draft, panel, close, unlock, reads }
}

test('a confirmed unlock refreshes a cached picker only on the next open and leaves the draft intact', async ({ page }) => {
  const { draft, panel, close, unlock, reads } = await room(page)
  await button(page, 'Choose emote').click()
  await expect(button(page, 'Sunrise')).toBeVisible()
  await expect(button(page, 'Snow')).toHaveCount(0)
  await button(page, 'Close emotes').click()
  await unlock()
  await expect(panel).toContainText('Reward redeemed.')
  await close()
  expect(await reads()).toBe(1)
  await button(page, 'Choose emote').click()
  await expect(button(page, 'Snow')).toBeVisible({ timeout: 2000 })
  await button(page, 'Close emotes').click()
  await button(page, 'Choose emote').click()
  await expect(button(page, 'Snow')).toBeVisible()
  expect(await reads()).toBe(2)
  await expect(draft).toHaveValue('Keep my draft')
  expect(await writes(page)).toMatchObject([{ name: 'TallyUnlockChosenSubscriberEmote' }])
})

test('an emote list started before an unlock settles cannot replace the refreshed picker', async ({ page }) => {
  const { draft, close, unlock, reads } = await room(page)
  await page.evaluate(() => Reflect.set(window, 'holdUnlock', true))
  await unlock()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishUnlock'))).toBe(true)
  await close()
  await button(page, 'Choose emote').click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishOldEmotes'))).toBe(true)
  await page.evaluate(() => Reflect.get(window, 'finishUnlock')())
  await expect.poll(reads, { timeout: 2000 }).toBe(2)
  await expect(button(page, 'Snow')).toBeVisible()
  await page.evaluate(() => {
    Reflect.get(window, 'finishOldEmotes')()
    return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
  await expect(button(page, 'Snow')).toBeVisible()
  await expect(draft).toHaveValue('Keep my draft')
  expect(await writes(page)).toHaveLength(1)
})

test('a lifted follower restriction allows a reviewed message reward and a fresh one stops the next attempt', async ({ page }) => {
  const { draft, panel, close } = await room(page, ['FOLLOWERS_ONLY'])
  await page.evaluate(() => { Reflect.get(window, 'accountOptions').chat.restrictions = [] })
  await button(page, 'Channel Points balance').click()
  const review = panel.getByRole('button', { name: /Highlight my message/ })
  await expect(review).toBeEnabled({ timeout: 2000 })
  await review.click()
  const message = panel.getByRole('textbox', { name: 'Message' })
  await message.fill('Well played')
  await message.press('Enter')
  expect(await writes(page)).toEqual([])
  await button(page, 'Send for 500 points').click()
  await expect(panel).toContainText('Message highlighted.')
  await review.click()
  await message.fill('One more')
  await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
  await button(page, 'Send for 500 points').click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.restrictions = ['FOLLOWERS_ONLY']
    Reflect.get(window, 'finishGrant')()
  })
  await expect(panel).toContainText('Only eligible followers can chat.')
  await close()
  await expect(draft).toHaveValue('Keep my draft')
  expect(await writes(page)).toMatchObject([{ name: 'TallySendHighlightedChatMessage', variables: {
    input: { channelID: '1', message: 'Well played', cost: 500 },
  } }])
})

test('a partial room check keeps the reward message and points local', async ({ page }) => {
  const { draft, panel, close } = await room(page)
  await page.evaluate(() => {
    const config = Reflect.get(window, 'accountOptions').chat
    const original = config.handle
    config.handle = (name: string) => name === 'TallyChatCheck' ? {
      currentUser: { id: '42', login: 'viewer' },
      user: { id: '1', login: 'lake', chatSettings: { rules: [] }, self: {} },
    } : original(name)
  })
  await button(page, 'Channel Points balance').click()
  await panel.getByRole('button', { name: /Highlight my message/ }).click()
  await panel.getByRole('textbox', { name: 'Message' }).fill('Keep this local')
  await button(page, 'Send for 500 points').click()
  await expect(panel).toContainText('Check chat restrictions')
  expect(await writes(page)).toEqual([])
  await close()
  await expect(draft).toHaveValue('Keep my draft')
})

for (const change of ['price', 'rules', 'warning']) {
  test('changes to the ' + change + ' during permission cancel a reward without losing the chat draft', async ({ page }) => {
    const { draft, panel, close } = await room(page)
    await button(page, 'Channel Points balance').click()
    await panel.getByRole('button', { name: /Highlight my message/ }).click()
    await panel.getByRole('textbox', { name: 'Message' }).fill('Thank you')
    await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
    await button(page, 'Send for 500 points').click()
    await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
    await page.evaluate(change => {
      const room = Reflect.get(window, 'accountOptions').chat
      if (change === 'price') Reflect.set(window, 'offerCost', 550)
      if (change === 'rules') room.rules = ['No requests']
      if (change === 'warning') room.warning = true
      Reflect.get(window, 'finishGrant')()
    }, change)
    const status = change === 'price' ? 'Reward changed.' : change === 'rules' ? 'No requests' : 'Moderator warning'
    await expect(panel).toContainText(status)
    await close()
    if (change !== 'price') {
      await button(page, 'Chat rules').click()
      await expect(page.getByRole('dialog', { name: 'Chat rules' })).toContainText(status)
    }
    expect(await writes(page)).toEqual([])
    await expect(draft).toHaveValue('Keep my draft')
  })
}
