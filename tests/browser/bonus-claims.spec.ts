import { expect, test, type Page } from '@playwright/test'
import { button, open, writes } from './chat-fixture'
import { choose, movableClock } from './fixture'

test('bonus claims refresh the authoritative balance inside the Channel Points panel', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    let claimed = false
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => {
      if (name === 'TallyClaimBonus') {
        claimed = true
        return { claimCommunityPoints: { claim: { id: 'bonus', pointsEarnedTotal: 50 }, currentPoints: 4150, error: null } }
      }
      if (name === 'TallyRewards' || name === 'TallyBonus') return {
        currentUser: { id: '42' }, user: { id: '1', channel: { id: '1',
          self: { communityPoints: { balance: claimed ? 4150 : 4100, availableClaim: claimed ? null : { id: 'bonus' } } },
          communityPointsSettings: { isEnabled: true, name: 'Pebbles', customRewards: [], automaticRewards: [] },
        } },
      }
    }
  })
  await button(page, 'Channel Points balance').click()
  await page.getByRole('button', { name: /Claim bonus/ }).click()
  expect(await writes(page)).toEqual([])
  await button(page, 'Confirm claim').click()
  await expect(page.getByRole('dialog', { name: 'Channel Points' })).toContainText('4150 Pebbles')
  expect(await writes(page)).toMatchObject([{ name: 'TallyClaimBonus', variables: { input: { channelID: '1', claimID: 'bonus' } } }])
})

const autoClaim = 'Auto-claim free bonuses'
const offerBonus = async (page: Page, defaults = false) => {
  if (!defaults) await choose(page, { chat: { autoClaim: false } })
  const room = await open(page)
  await page.evaluate(() => {
    Reflect.set(window, 'bonusId', 'first')
    Reflect.get(window, 'accountOptions').chat.handle = (name: string, variables: { input?: { claimID?: string } }) => {
      if (name === 'TallyBonus' || name === 'TallyRewards') {
        const id = Reflect.get(window, 'bonusId')
        const channelID = Reflect.get(window, 'accountOptions').chat.channelID ?? '1'
        return {
          currentUser: { id: '42' }, user: { id: channelID, channel: { id: channelID,
            self: { communityPoints: { balance: 4100, availableClaim: id ? { id } : null } },
            communityPointsSettings: { isEnabled: true, customRewards: [], name: 'Pebbles',
              automaticRewards: [{ id: 'paid', type: 'SEND_HIGHLIGHTED_MESSAGE', pricingType: 'POINTS',
                cost: 10, isEnabled: true, isInStock: true }] },
          } },
        }
      }
      if (name === 'TallyClaimBonus') {
        const result = { claimCommunityPoints: {
          claim: { id: Reflect.get(window, 'uncertain') ? 'other' : variables.input?.claimID }, currentPoints: 6200, error: null,
        } }
        if (Reflect.get(window, 'holdClaim')) return new Promise(resolve => {
          Reflect.set(window, 'finishClaim', () => resolve(result))
        })
        return result
      }
    }
  })
  const toggle = async (enabled: boolean) => {
    await button(page, 'Chat settings').click()
    await page.getByLabel(autoClaim).setChecked(enabled, { timeout: 1700 })
    await button(page, 'Done').click()
  }
  const checks = () => page.evaluate(() => Reflect.get(window, 'chatOperations')
    .filter((op: { name: string }) => op.name === 'TallyBonus').length)
  const visit = async (login: string, channel: string, id: string | null) => {
    await page.evaluate(({ login, channel, id }) => {
      Reflect.get(window, 'accountOptions').chat.channelID = channel
      Reflect.set(window, 'bonusId', id)
      location.hash = '#/live/' + login
    }, { login, channel, id })
    await expect(page.getByRole('heading', { name: login, exact: true })).toBeVisible()
    await expect(button(page, 'Channel Points balance')).toBeVisible()
  }
  return { ...room, toggle, checks, visit }
}

test('declining Interaction leaves bonuses alone until the viewer turns them on', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => Reflect.set(window, 'skipAccess', ['interaction']))
  const { toggle, checks } = await offerBonus(page, true)
  await page.clock.fastForward(31_000)
  await button(page, 'Chat settings').click()
  await expect(page.getByLabel(autoClaim)).not.toBeChecked()
  expect(await checks()).toBe(0)
  expect(await writes(page)).toEqual([])
  await button(page, 'Done').click()
  await toggle(true)
  await expect.poll(() => writes(page)).toMatchObject([{ name: 'TallyClaimBonus' }])
})

test('automatic bonuses start on and only claim the current free offer once', async ({ page }) => {
  await page.clock.install()
  const { toggle, checks, draft } = await offerBonus(page, true)
  await draft.fill('Local draft')
  await button(page, 'Chat settings').click()
  await expect(page.getByLabel(autoClaim)).toBeChecked()
  await button(page, 'Done').click()
  expect(await checks()).toBe(0)
  await page.clock.fastForward(31_000)
  await expect.poll(() => writes(page)).toEqual([{ name: 'TallyClaimBonus', write: true, cookies: 'native',
    variables: { input: { channelID: '1', claimID: 'first' } } }])
  await expect(button(page, 'Channel Points balance')).toContainText('6.2K')
  await expect(draft).toHaveValue('Local draft')
  expect(await page.evaluate(() => localStorage.getItem('tally.prefs') ?? '')).not.toContain('bonus')
  await toggle(false)
  await toggle(true)
  await expect.poll(checks).toBeGreaterThan(1)
  await toggle(false)
  expect(await writes(page)).toHaveLength(1)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tally.prefs')!).chat.autoClaim)).toBe(false)
})

test('one trusted opt-in follows the Twitch session across channels and switching it off applies everywhere', async ({ page }) => {
  const { toggle, visit } = await offerBonus(page)
  await toggle(true)
  await expect.poll(() => writes(page)).toHaveLength(1)
  await visit('studio', '2', 'second')
  await expect.poll(() => writes(page)).toMatchObject([
    { name: 'TallyClaimBonus', variables: { input: { channelID: '1', claimID: 'first' } } },
    { name: 'TallyClaimBonus', variables: { input: { channelID: '2', claimID: 'second' } } },
  ])
  await visit('lake', '1', 'first')
  await button(page, 'Chat settings').click()
  await expect(page.getByLabel(autoClaim)).toBeChecked()
  await page.getByLabel(autoClaim).uncheck()
  await button(page, 'Done').click()
  await visit('studio', '2', 'third')
  await button(page, 'Chat settings').click()
  await expect(page.getByLabel(autoClaim)).not.toBeChecked()
  expect(await writes(page)).toHaveLength(2)
})

test('a late uncertain claim turns off the same opt-in after a channel change', async ({ page }) => {
  const { toggle, visit } = await offerBonus(page)
  await page.evaluate(() => { Object.assign(window, { holdClaim: true, uncertain: true }) })
  await toggle(true)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishClaim'))).toBe(true)
  await visit('studio', '2', null)
  await page.evaluate(() => Reflect.get(window, 'finishClaim')())
  await expect(page.getByText('Auto-claim stopped. Check your points.')).toBeVisible({ timeout: 1800 })
  await button(page, 'Chat settings').click()
  await expect(page.getByLabel(autoClaim)).not.toBeChecked()
  expect(await writes(page)).toHaveLength(1)
})

test('a script cannot opt the viewer into automatic bonuses', async ({ page }) => {
  const { checks } = await offerBonus(page)
  await button(page, 'Chat settings').click()
  const toggle = page.getByLabel(autoClaim)
  await toggle.evaluate(node => (node as HTMLInputElement).click())
  await expect(toggle).not.toBeChecked({ timeout: 1000 })
  await toggle.evaluate(node => node.closest('label')!.click())
  await expect(toggle).not.toBeChecked({ timeout: 1000 })
  await button(page, 'Done').click()
  expect(await checks()).toBe(0)
  expect(await writes(page)).toEqual([])
})

test('a manual claim with a delayed response cannot be repeated by automatic bonuses', async ({ page }) => {
  const { toggle, checks } = await offerBonus(page)
  await page.evaluate(() => Reflect.set(window, 'bonusId', null))
  await toggle(true)
  await expect.poll(checks).toBe(1)
  await page.evaluate(() => { Object.assign(window, { bonusId: 'manual', holdClaim: true }) })
  await button(page, 'Channel Points balance').click()
  await button(page, 'Claim bonus').click()
  await button(page, 'Confirm claim').click()
  await expect.poll(() => writes(page)).toHaveLength(1)
  await page.getByRole('dialog', { name: 'Channel Points' }).getByRole('button', { name: 'Close', exact: true }).click()
  await page.evaluate(() => Reflect.get(window, 'finishClaim')())
  await expect(button(page, 'Channel Points balance')).toContainText('6.2K', { timeout: 1500 })
  const prior = await checks()
  await toggle(false)
  await toggle(true)
  await expect.poll(checks).toBeGreaterThan(prior)
  await toggle(false)
  expect(await writes(page)).toHaveLength(1)
})

test('automatic bonuses recheck the exact offer after permission without fetching the reward catalog', async ({ page }) => {
  const { toggle } = await offerBonus(page)
  await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
  await toggle(true)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  await page.evaluate(() => {
    Reflect.set(window, 'bonusId', 'replacement')
    Reflect.get(window, 'finishGrant')()
  })
  await expect(page.getByText('Auto-claim stopped. Check your points.')).toBeVisible({ timeout: 1400 })
  expect(await writes(page)).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'chatOperations').some((x: { name: string }) =>
    x.name === 'TallyRewards'))).toBe(false)
})

test('automatic bonuses recheck during playback and leave no timer when switched off', async ({ page }) => {
  await page.clock.install()
  const { toggle, checks } = await offerBonus(page)
  await page.evaluate(() => Reflect.set(window, 'bonusId', null))
  await toggle(true)
  await expect.poll(checks).toBe(1)
  await page.evaluate(() => Reflect.set(window, 'bonusId', 'later'))
  await page.clock.fastForward(31_000)
  await expect.poll(() => writes(page)).toMatchObject([
    { name: 'TallyClaimBonus', variables: { input: { channelID: '1', claimID: 'later' } } },
  ])
  await toggle(false)
  const stopped = await checks()
  await page.clock.fastForward(31_000)
  expect(await checks()).toBe(stopped)
  expect(await writes(page)).toHaveLength(1)
})

test('automatic bonuses ask again, less and less often, while Twitch does not answer, and stop at a no', async ({ page }) => {
  await page.clock.install()
  const { toggle, checks } = await offerBonus(page)
  await page.evaluate(() => {
    const config = Reflect.get(window, 'accountOptions').chat
    const handle = config.handle
    config.handle = (name: string, args: unknown) => name === 'TallyBonus' && Reflect.get(window, 'noAnswer') ? null : handle(name, args)
    Object.assign(window, { noAnswer: true })
  })
  await toggle(true)
  await expect.poll(checks).toBe(1)
  for (const [seconds, count] of [[31, 1], [31, 2], [62, 2], [62, 3]] as const) {
    await page.clock.fastForward(seconds * 1000)
    await expect.poll(checks).toBe(count)
  }
  const video = page.locator('video.main-video')
  await video.evaluate((node: HTMLVideoElement) => node.pause())
  await page.evaluate(() => { Object.assign(window, { noAnswer: false, denyEvaluation: true }) })
  // Twitch's page has closed by then, and the next one asks for leave again.
  await page.clock.fastForward(46_000)
  await expect(page.getByText('Auto-claim stopped. Check your points.')).toHaveCount(0)
  await video.evaluate((node: HTMLVideoElement) => node.play())
  await expect(page.getByText('Auto-claim stopped. Check your points.')).toBeVisible()
  expect(await writes(page)).toEqual([])
})

test('turning off automatic bonuses cancels a pending permission', async ({ page }) => {
  const { toggle } = await offerBonus(page)
  await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
  await toggle(true)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  await toggle(false)
  await page.evaluate(() => Reflect.get(window, 'finishGrant')())
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'chatOperations')
    .some((op: { name: string }) => op.name === 'TallyChatCheck'))).toBe(true)
  expect(await writes(page)).toEqual([])
})

test('an unconfirmed automatic bonus stops further claims and leaves a manual balance check', async ({ page }) => {
  const { toggle } = await offerBonus(page)
  await page.evaluate(() => Reflect.set(window, 'uncertain', true))
  await toggle(true)
  await expect(page.getByText('Auto-claim stopped. Check your points.')).toBeVisible()
  await button(page, 'Chat settings').click()
  await expect(page.getByLabel(autoClaim)).not.toBeChecked()
  await button(page, 'Done').click()
  await button(page, 'Channel Points balance').click()
  await expect(page.getByRole('dialog', { name: 'Channel Points' })).toContainText('4100 Pebbles')
  expect(await writes(page)).toHaveLength(1)
})

test('automatic bonuses wait through a pause and a hidden tab, then check the next offer', async ({ page }) => {
  const { toggle, checks } = await offerBonus(page)
  const video = page.locator('video.main-video')
  await video.evaluate((v: HTMLVideoElement) => v.pause())
  await toggle(true)
  expect(await checks()).toBe(0)
  const visibility = (hidden: boolean) => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await visibility(true)
  await video.evaluate((v: HTMLVideoElement) => v.play())
  await expect(video).toHaveJSProperty('paused', false)
  expect(await checks()).toBe(0)
  await visibility(false)
  await expect.poll(() => writes(page)).toHaveLength(1)
  await expect(button(page, 'Channel Points balance')).toContainText('6.2K')
  await visibility(true)
  await page.evaluate(() => Reflect.set(window, 'bonusId', 'second'))
  await visibility(false)
  await expect.poll(() => writes(page)).toMatchObject([
    { name: 'TallyClaimBonus', variables: { input: { claimID: 'first' } } },
    { name: 'TallyClaimBonus', variables: { input: { claimID: 'second' } } },
  ])
  await toggle(false)
})

test('automatic bonuses stop when the account changes during permission', async ({ page }) => {
  const { toggle } = await offerBonus(page)
  await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
  await toggle(true)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.viewerID = '123'
    Reflect.get(window, 'finishGrant')()
  })
  await expect(page.getByText('Auto-claim stopped. Check your points.')).toBeVisible()
  await button(page, 'Chat settings').click()
  await expect(page.getByLabel(autoClaim)).not.toBeChecked()
  expect(await writes(page)).toEqual([])
})

test('automatic bonuses stop pending approval on buffer loss and keep an unsent offer eligible', async ({ page }) => {
  const { toggle } = await offerBonus(page)
  await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
  await toggle(true)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  const video = page.locator('video.main-video')
  await video.evaluate(node => {
    Object.defineProperty(node, 'readyState', { configurable: true, value: 2 })
    node.dispatchEvent(new Event('waiting'))
    Reflect.get(window, 'finishGrant')()
  })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'chatOperations')
    .some((op: { name: string }) => op.name === 'TallyChatCheck'))).toBe(true)
  expect(await writes(page)).toEqual([])
  await video.evaluate(node => {
    Reflect.set(window, 'holdChatWrite', false)
    Reflect.deleteProperty(node, 'readyState')
    node.dispatchEvent(new Event('playing'))
  })
  await expect.poll(() => writes(page)).toMatchObject([{ name: 'TallyClaimBonus', variables: { input: { claimID: 'first' } } }])
})

/** Auto-claim in FKN Desktop, whose question for a bonus is open. It hides the page meanwhile, so the answer reaches a check that has already ended. */
const desktopQuestion = async (page: Page) => {
  await movableClock(page)
  await page.addInitScript(() => Reflect.set(window, 'desktopBridge', 'current'))
  const { toggle, visit } = await offerBonus(page)
  await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
  await toggle(true)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  return {
    visit,
    answer: async (state: object) => {
      await page.evaluate(state => {
        Object.assign(window, { holdChatWrite: false }, state)
        Reflect.get(window, 'finishGrant')()
      }, state)
      await expect.poll(() => page.evaluate(() => document.hidden)).toBe(false)
    },
    asked: () => page.evaluate(() => Reflect.get(window, 'questions').filter((asked: string) => asked.startsWith('interaction'))),
  }
}

for (const [when, seconds] of [['at once', 0], ['after 46 seconds', 46], ['after 11 minutes', 660], ['on another channel', 1]] as const) test('FKN Desktop asks for a bonus once, also when its question is closed ' + when, async ({ page }) => {
  const { visit, answer, asked } = await desktopQuestion(page)
  if (when === 'on another channel') await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.channelID = '2'
    location.hash = '#/live/studio'
  })
  if (seconds) await page.clock.fastForward(seconds * 1000)
  await answer({ denyChatWrite: true })
  const stopped = page.getByText('Auto-claim stopped. Check your points.')
  await expect(stopped).toBeVisible()
  // Neither a closed panel nor the next channel brings the question back.
  await button(page, 'Chat settings').click()
  await button(page, 'Done').click()
  await visit('studio', '2', 'third')
  await expect(stopped).toBeVisible()
  await page.clock.fastForward(31_000)
  await page.waitForTimeout(1000)
  expect(await asked()).toHaveLength(1)
  expect(await writes(page)).toEqual([])
})

test('in FKN Desktop a late yes to a bonus counts, also when the next read of the account fails', async ({ page }) => {
  const { answer, asked } = await desktopQuestion(page)
  await page.clock.fastForward(46_000)
  await answer({ failChatRead: 1 })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'failChatRead'))).toBe(0)
  await page.clock.fastForward(31_000)
  await expect.poll(() => writes(page)).toMatchObject([{ name: 'TallyClaimBonus', variables: { input: { claimID: 'first' } } }])
  expect(await asked()).toHaveLength(1)
  await expect(page.getByText('Auto-claim stopped. Check your points.')).toHaveCount(0)
})

test('a declined bonus stays stopped after switching into and out of anonymous chat', async ({ page }) => {
  const { toggle, checks } = await offerBonus(page)
  await page.evaluate(() => Reflect.set(window, 'denyChatWrite', true))
  await toggle(true)
  await expect(page.getByText('Auto-claim stopped. Check your points.')).toBeVisible()
  await button(page, 'Chat settings').click()
  await expect(page.getByLabel(autoClaim)).not.toBeChecked()
  await page.getByLabel('Anonymous chat').check()
  await expect(page.getByLabel(autoClaim)).toHaveCount(0)
  await expect(page.getByText('Auto-claim stopped. Check your points.')).toHaveCount(0)
  await page.getByLabel('Anonymous chat').uncheck()
  await button(page, 'Done').click()
  await expect(button(page, 'Channel Points balance')).toBeVisible()
  await button(page, 'Chat settings').click()
  await expect(page.getByLabel(autoClaim)).not.toBeChecked()
  expect(await checks()).toBe(1)
  expect(await writes(page)).toEqual([])
})
