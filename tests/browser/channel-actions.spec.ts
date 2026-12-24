import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serve, stored } from './fixture'

const open = async (page: Page, login = 'lake', subscriptions: Record<string, string> = { lake: 'off' }) => {
  await serve(page, 'dist')
  await page.addInitScript(follows => {
    if (window === window.top) sessionStorage.setItem('tally.reconnect', '1')
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'fixtureFollows', follows)
    Reflect.set(window, 'channelPage', true)
  }, subscriptions)
  await page.goto('/#/live/' + login)
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  await expect(page.locator('.player video')).toHaveJSProperty('paused', false)
  return (await page.locator('.player video').elementHandle())!
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const log = (page: Page) => page.evaluate(() => Reflect.get(window, 'accountChanges') ?? [])
const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ })
const compact = (page: Page) => page.getByRole('navigation', { name: 'Channels', exact: true })

test('a direct channel visit gets a followed heart and muted bell without first opening Following', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  const video = await open(page)
  await expect(button(page, 'Unfollow')).toBeEnabled({ timeout: 2400 })
  await expect(button(page, 'Follow')).toHaveCount(0)
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off')
  await expect(compact(page)).toHaveCSS('width', '68px')
  await expect(compact(page).locator('[href="#/live/lake"]')).toHaveCount(1)
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
  await expect(page.locator('a[href*="twitch.tv"], .action-dialog')).toHaveCount(0)
  expect(await log(page)).toEqual([])
  await page.keyboard.press('Alt+t')
  await page.getByRole('button', { name: 'Channel details' }).click()
  await expect(page.locator('.stream-overlay')).toBeVisible()
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off')
  await page.keyboard.press('Escape')
  expect(await video.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['lake'])
})

test('following and confirmed unfollowing update the current channel in place', async ({ page }) => {
  const video = await open(page, 'lake', { river: 'always' })
  await button(page, 'Follow').click()
  await expect(button(page, 'Unfollow')).toBeEnabled({ timeout: 2500 })
  await expect(bell(page)).toHaveAccessibleName('Notifications: Personalized')
  await expect(compact(page).getByRole('region', { name: 'Followed Channels' }).locator('[href="#/live/lake"]')).toHaveCount(1)
  await button(page, 'Unfollow').click()
  const dialog = page.getByRole('dialog', { name: 'Unfollow lake?' })
  await expect(dialog).toBeVisible()
  await dialog.getByText('Cancel').click()
  expect(await log(page)).toEqual(['follow lake'])
  await button(page, 'Unfollow').click()
  await dialog.getByRole('button', { name: 'Unfollow', exact: true }).click()
  await expect(button(page, 'Follow')).toBeEnabled()
  await expect(bell(page)).toHaveCount(0)
  expect(await log(page)).toEqual(['follow lake', 'unfollow lake'])
  expect(await video.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
  await expect(page).toHaveURL(/#\/live\/lake$/)
  expect(page.context().pages()).toHaveLength(1)
})

test('the notification picker commits only the selected mode and keeps other accounts intact', async ({ page }) => {
  const video = await open(page, 'lake', { river: 'off', lake: 'off' })
  await expect(bell(page)).toBeEnabled({ timeout: 2200 })
  for (const name of ['Personalized', 'Always', 'Go Live Only', 'Off']) {
    await bell(page).click()
    const menu = page.getByRole('group', { name: 'Channel notifications' })
    await expect(menu.getByRole('button')).toHaveCount(4)
    await menu.getByRole('button', { name, exact: true }).click()
    await expect(bell(page)).toHaveAccessibleName('Notifications: ' + name)
    await expect(bell(page)).toBeEnabled()
    await expect(menu).toHaveCount(0)
  }
  expect(await log(page)).toEqual(['lake personalized', 'lake always', 'lake live', 'lake off'])
  expect(await page.evaluate(() => Reflect.get(window, 'fixtureFollows').river)).toBe('off')
  await bell(page).click()
  await page.keyboard.press('Escape')
  await expect(bell(page)).toBeFocused()
  expect(await video.evaluate(node => node.isConnected)).toBe(true)
})

test('an unknown state never shows Follow and a refused action does not change confirmed state', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'denyAccountRead', true))
  await open(page, 'lake', {})
  await expect(button(page, 'Retry follow status')).toBeVisible({ timeout: 1900 })
  await expect(button(page, 'Follow')).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window, 'denyAccountRead', false))
  await button(page, 'Retry follow status').click()
  await expect(button(page, 'Follow')).toBeEnabled()
  await page.evaluate(() => Reflect.set(window, 'denyAccountWrite', true))
  await button(page, 'Follow').click()
  await expect(page.getByRole('status').filter({ hasText: /declined/i })).toBeVisible()
  await expect(button(page, 'Follow')).toBeEnabled()
  await expect(button(page, 'Unfollow')).toHaveCount(0)
  expect(await log(page)).toEqual([])
})

test('a followed channel beyond the initial grid receives its own bell and read-only balances', async ({ page }) => {
  const other = Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['row' + i, 'always']))
  await page.addInitScript(() => Reflect.set(window, 'lazyAccount', 'lake'))
  await open(page, 'lake', { ...other, lake: 'off' })
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off')
  await expect(page.getByTitle('Bits balance')).toHaveText('2.6K')
  await expect(page.getByTitle('Channel Points balance')).toHaveText('4.1K')
  expect(await log(page)).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'accountVisits'))).toEqual([
    '/directory/following/channels',
  ])
  await expect(page.getByTitle('Channel controls')).toHaveCount(0)
  expect(await stored(page)).toEqual({ local: { 'tally.reconnect': '1' }, tab: {} })
  await button(page, 'Chat settings').click()
  await page.getByLabel('Anonymous chat').check()
  await button(page, 'Done').click()
  await expect(page.getByTitle('Bits balance')).toHaveCount(0)
  await expect(page.getByTitle('Channel Points balance')).toHaveCount(0)
  expect(await stored(page)).toEqual({ tab: {},
    local: { 'tally.reconnect': '1', 'tally.prefs': JSON.stringify({ chat: { anonymous: true } }) } })
})

test('a full first page of 64 follows can stay unchanged until a later viewport reveals the bell', async ({ page }) => {
  const rows = Object.fromEntries(Array.from({ length: 64 }, (_, i) => ['row' + i, 'always']))
  await page.addInitScript(() => Object.assign(window, { lazyAccount: 'lake', lazyHeight: 5000 }))
  await open(page, 'lake', { ...rows, lake: 'off' })
  await expect(button(page, 'Unfollow')).toBeVisible()
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off', { timeout: 4300 })
  await bell(page).click()
  await button(page, 'Always').click()
  await expect(bell(page)).toHaveAccessibleName('Notifications: Always')
  expect(await log(page)).toEqual(['lake always'])
})

test('an unfamiliar bell is resolved from the selected menu item without a settings change', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'accountOptions', { noIcon: true }))
  await open(page, 'lake', { lake: 'live' })
  await expect(bell(page)).toHaveAccessibleName('Notifications')
  await bell(page).click()
  const menu = page.getByRole('group', { name: 'Channel notifications' })
  await expect(menu.getByRole('button', { name: 'Go Live Only' })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(bell(page)).toHaveAccessibleName('Notifications: Go Live Only')
  expect(await log(page)).toEqual([])
})

test('switching channels while an interaction is pending cancels it and discards old state', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'holdAccountWrite', true))
  await open(page, 'lake', { river: 'always' })
  await button(page, 'Follow').click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'resumeWrite'))).toBe(true)
  await page.evaluate(() => { location.hash = '#/live/river' })
  await expect(bell(page)).toHaveAccessibleName('Notifications: Always')
  await page.evaluate(() => Reflect.get(window, 'resumeWrite')())
  await expect(button(page, 'Unfollow')).toBeEnabled()
  await expect(page.getByTitle('Channel controls')).toHaveCount(0)
  await expect(page.locator('.player video')).toHaveJSProperty('paused', false)
  expect(await log(page)).toEqual([])
})

test('a late read after disconnect never restores a heart, balance or sidebar entry', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'holdAccount', true))
  const video = await open(page)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'resumeAccount'))).toBe(true)
  await expect(button(page, 'Follow')).toHaveCount(0)
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await expect(button(page, 'Sign in')).toBeVisible()
  await page.evaluate(() => Reflect.get(window, 'resumeAccount')())
  await expect(page.getByTitle('Channel controls')).toHaveCount(0)
  await expect(bell(page)).toHaveCount(0)
  await expect(page.locator('.chat-balances')).toHaveCount(0)
  expect(await video.evaluate(el => el.isConnected)).toBe(true)
  expect(await log(page)).toEqual([])
})

test('a mismatched viewer card cannot change the current follow', async ({ page }) => {
  await page.clock.install()
  await open(page, 'lake', {})
  await expect(button(page, 'Follow')).toBeEnabled()
  await page.evaluate(() => Reflect.set(window, 'accountOptions', { wrongCard: true }))
  await button(page, 'Follow').click()
  await page.clock.runFor(7500)
  await expect(page.getByText('Change not confirmed.')).toBeVisible()
  expect(await log(page)).toEqual([])
  await expect(button(page, 'Follow')).toBeEnabled()
})

for (const confirmUnfollow of [true, 'legacy']) {
  test('unfollow confirms once on the ' + (confirmUnfollow === true ? 'current alert dialog' : 'legacy dialog'), async ({ page }) => {
    await page.addInitScript(value => Reflect.set(window, 'accountOptions', { confirmUnfollow: value }), confirmUnfollow)
    const video = await open(page, 'lake', { river: 'always', lake: 'personalized' })
    await button(page, 'Unfollow').click()
    await page.getByRole('dialog').getByRole('button', { name: 'Unfollow', exact: true }).click()
    await expect(button(page, 'Follow')).toBeEnabled()
    expect(await log(page)).toEqual(['unfollow lake'])
    expect(await page.evaluate(() => Reflect.get(window, 'fixtureFollows'))).toEqual({ river: 'always' })
    expect(await video.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
  })
}

for (const confirmUnfollow of ['duplicate', 'existing']) {
  test('unfollow rejects ' + confirmUnfollow + ' confirmations', async ({ page }) => {
    await page.clock.install()
    await page.addInitScript(value => Reflect.set(window, 'accountOptions', { confirmUnfollow: value }), confirmUnfollow)
    await open(page)
    await button(page, 'Unfollow').click()
    await page.getByRole('dialog').getByRole('button', { name: 'Unfollow', exact: true }).click()
    await page.clock.runFor(6000)
    await expect(page.getByText('Change not confirmed.')).toBeVisible()
    expect(await log(page)).toEqual([])
    await expect(button(page, 'Unfollow')).toBeEnabled()
  })
}

test('a stopped interaction never appears successful, and repeat presses do not repeat an outstanding click', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => Reflect.set(window, 'accountOptions', { ignoreChange: true }))
  await open(page, 'lake', {})
  await expect(button(page, 'Follow')).toBeEnabled()
  await button(page, 'Follow').evaluate((control: HTMLButtonElement) => { control.click(); control.click() })
  await page.clock.runFor(6500)
  await expect(page.getByText('Change not confirmed.')).toBeVisible()
  await expect(button(page, 'Follow')).toBeEnabled()
  await expect(button(page, 'Unfollow')).toHaveCount(0)
  expect(await log(page)).toEqual(['follow lake'])
})

test('signing in from a guest follow button checks existing membership without submitting a change', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'channelPage', true)
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'fixtureFollows', { lake: 'off' })
  })
  await page.goto('/#/live/lake')
  const el = await page.locator('.player video').elementHandle()
  await button(page, 'Follow').click()
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off')
  await expect(page.locator('a[target="_blank"], iframe[title="Twitch sign-in"]')).toHaveCount(0)
  expect(await log(page)).toEqual([])
  expect(await el?.evaluate(v => v.isConnected)).toBe(true)
})

test('a reconnecting account does not flash an unfollowed state before it is checked', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    if (window === window.top) sessionStorage.setItem('tally.reconnect', '1')
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'extensionMissing', true)
    Reflect.set(window, 'fixtureFollows', { lake: 'off' })
    Reflect.set(window, 'channelPage', true)
  })
  await page.goto('/#/live/lake')
  await expect(button(page, 'Cancel')).toBeVisible()
  // Tally waits for the extension until two seconds after the page started, so answer without delay.
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'checkedExtension')), { intervals: [10] }).toBe(true)
  await expect(button(page, 'Follow')).toHaveCount(0, { timeout: 700 })
  await page.evaluate(() => {
    Reflect.set(window, 'extensionMissing', false)
    Reflect.get(window, 'extensionEvents').dispatchEvent(new CustomEvent('statuschange', { detail: { enabled: true } }))
  })
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off')
  expect(await log(page)).toEqual([])
})

test('the toolbar keeps account actions in reach and leaves one Bits balance in chat', async ({ page }) => {
  const video = await open(page)
  const bar = page.locator('.toolbar')
  await expect(page.getByTitle('Bits balance')).toHaveText('2.6K', { timeout: 2400 })
  await expect(bar).not.toContainText('2.6K Bits')
  const more = bar.getByRole('button', { name: 'More channel options' })
  await more.click()
  await bar.getByRole('button', { name: 'Hide chat' }).click()
  await expect(page.getByRole('log')).toBeHidden()
  await more.click()
  await bar.getByRole('button', { name: 'Show chat' }).click()
  await expect(page.getByRole('log')).toBeVisible()
  await page.evaluate(() => { Reflect.get(window, 'fixtureFollows').lake = 'live' })
  await more.click()
  await button(page, 'Refresh channel status').click()
  await expect(bell(page)).toHaveAccessibleName('Notifications: Go Live Only')
  expect(await video.evaluate(el => el.isConnected && !(el as HTMLVideoElement).paused)).toBe(true)
  expect(await log(page)).toEqual([])
})

test('the phone bell menu fits beside chat and does not cause horizontal scrolling', async ({ page }) => {
  await open(page)
  for (const width of [280, 320, 390, 520, 650, 820, 822, 1300]) {
    await page.setViewportSize({ width, height: 815 })
    await bell(page).click()
    const menu = page.getByRole('group', { name: 'Channel notifications' })
    await expect(menu).toBeInViewport({ ratio: 1, timeout: 1400 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.keyboard.press('Escape')
  }
})

test('the first incomplete card cannot present a temporary Follow control for an existing follow', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.set(window, 'accountOptions', { hydrating: true })
    const errors: string[] = []
    Reflect.set(window, 'falseButtons', errors)
    new MutationObserver(() => {
      if (document.querySelector('.following-link') && document.querySelector('button[aria-label="Follow"]:not(:disabled)')) errors.push('Follow')
    }).observe(document, { childList: true, subtree: true, attributes: true })
  })
  await open(page)
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off', { timeout: 3200 })
  expect(await page.evaluate(() => Reflect.get(window, 'falseButtons'))).toEqual([])
  expect(await log(page)).toEqual([])
})

for (const operation of ['notifications', 'unfollow']) {
  test(operation + ' rejects a temporary change that Twitch rolls back', async ({ page }) => {
    await page.addInitScript(() => Reflect.set(window, 'accountOptions', { rollback: true }))
    await open(page)
    await expect(bell(page)).toHaveAccessibleName('Notifications: Off')
    if (operation === 'notifications') {
      await bell(page).click()
      await button(page, 'Always').click()
    } else {
      await button(page, 'Unfollow').click()
      await page.getByRole('dialog').getByRole('button', { name: 'Unfollow' }).click()
    }
    await expect(page.getByText('Change not confirmed.')).toBeVisible({ timeout: 3500 })
    await expect(bell(page)).toHaveAccessibleName('Notifications: Off')
    await expect(button(page, 'Unfollow')).toBeEnabled()
    expect(await log(page)).toHaveLength(1)
    expect(await page.evaluate(() => Reflect.get(window, 'fixtureFollows').lake)).toBe('off')
  })
}

test('anonymous chat selected during a pending account read prevents a private chat read', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'holdAccount', true))
  await open(page)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'resumeAccount'))).toBe(true)
  await button(page, 'Chat settings').click()
  await page.getByLabel('Anonymous chat').check()
  await button(page, 'Done').click()
  await page.evaluate(() => {
    Reflect.set(window, 'holdAccount', false)
    Reflect.get(window, 'resumeAccount')()
  })
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off')
  await expect(bell(page)).toBeEnabled()
  await expect(page.getByTitle('Channel controls')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'chatOperations') ?? [])).toEqual([])
  await expect(page.getByTitle('Bits balance')).toHaveCount(0)
})

test('returning to a channel opened in a background tab loads its balances exactly once', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true }))
  const player = await open(page)
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off')
  await expect(page.getByTitle('Channel controls')).toHaveCount(0)
  await expect(page.locator('.chat-balances')).toHaveCount(0)
  expect(await page.evaluate(() => (Reflect.get(window, 'chatOperations') ?? []).map((op: { name: string }) => op.name)))
    .toEqual(['TallyPlaybackBenefit'])
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    for (let i = 0; i < 3; i++) document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByTitle('Bits balance')).toHaveText('2.6K', { timeout: 2600 })
  await expect(page.getByTitle('Channel Points balance')).toHaveText('4.1K')
  await expect(page.getByTitle('Channel controls')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'accountVisits'))).toEqual([
    '/directory/following/channels', '/directory/following/channels',
  ])
  expect(await log(page)).toEqual([])
  expect(await player.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
})

test('a card that did not load in the background can supply its bell on return', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    Object.assign(window, { lazyAccount: 'lake', lazyHeight: 30_000 })
  })
  await open(page)
  await expect(bell(page)).toBeEnabled()
  await expect(bell(page)).toHaveAccessibleName('Notifications')
  await expect(page.getByTitle('Channel controls')).toHaveCount(0)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    Reflect.deleteProperty(window, 'lazyAccount')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off', { timeout: 3200 })
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  expect(await log(page)).toEqual([])
})

test('switching to anonymous chat while hidden cancels a deferred balance check', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true }))
  await open(page)
  await expect(bell(page)).toHaveAccessibleName('Notifications: Off')
  await expect(page.getByTitle('Channel controls')).toHaveCount(0)
  await button(page, 'Chat settings').click()
  await page.getByLabel('Anonymous chat').check()
  await button(page, 'Done').click()
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(bell(page)).toBeEnabled()
  expect(await page.evaluate(() => (Reflect.get(window, 'chatOperations') ?? []).map((op: { name: string }) => op.name)))
    .toEqual(['TallyPlaybackBenefit'])
  await expect(page.locator('.chat-balances')).toHaveCount(0)
})

test('the directory can supply balances late without loading any chat page', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'accountOptions', { late: 'bits' }))
  await open(page)
  await expect(page.getByTitle('Channel Points balance')).toHaveText('4.1K')
  await expect(page.getByTitle('Bits balance')).toHaveText('2.6K', { timeout: 1500 })
  expect(await log(page)).toEqual([])
})

test('leaving anonymous chat reads the current balances again without changing the follow', async ({ page }) => {
  await open(page)
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  await button(page, 'Chat settings').click()
  await page.getByLabel('Anonymous chat').check()
  await expect(page.getByTitle('Bits balance')).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window, 'accountOptions', { bits: '391' }))
  await page.getByLabel('Anonymous chat').uncheck()
  await button(page, 'Done').click()
  await expect(page.getByTitle('Bits balance')).toHaveText('391', { timeout: 2500 })
  expect(await log(page)).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['lake'])
})

test('a declined read on refresh drops the previous private balances and bell', async ({ page }) => {
  await open(page)
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  await page.evaluate(() => Reflect.set(window, 'denyAccountRead', true))
  await button(page, 'More channel options').click()
  await button(page, 'Refresh channel status').click()
  await expect(page.getByText(/Permission declined/)).toBeVisible()
  await expect(page.getByTitle('Bits balance')).toHaveCount(0, { timeout: 1000 })
  await expect(bell(page)).toHaveCount(0)
  await expect(button(page, 'Retry follow status')).toBeVisible()
})
