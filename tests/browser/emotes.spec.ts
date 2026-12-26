import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { serve } from './fixture'

const enter = async (page: Page, community = true, signed = true, prepare?: () => Promise<void>) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'fixtureReturning', true))
  if (community) await page.route('https://api.betterttv.net/3/cached/emotes/global', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' },
    json: [{ id: 'one', code: 'Wave' }, { id: 'two', code: 'Watch' }],
  }))
  await prepare?.()
  let push: (line: string) => void
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, ws => {
    push = line => ws.send(line + '\r\n')
    ws.onMessage(message => {
      if (String(message).startsWith('NICK')) push(':tmi.twitch.tv 001 guest :ready')
      if (String(message).startsWith('JOIN')) push('@room-id=1 :tmi.twitch.tv ROOMSTATE #twitchdev')
    })
  })
  await page.goto('/#/live/twitchdev')
  if (signed) await page.getByText('Sign in to chat', { exact: true }).click()
  const input = page.getByLabel(signed ? 'Message' : 'Chat draft', { exact: true })
  await expect(input).toBeVisible()
  return { input, push: (line: string) => push(line) }
}

test('Tab considers emotes before names, reverses, cancels and lets focus leave', async ({ page }) => {
  const { input, push } = await enter(page)
  push('@id=one;display-name=Wallace :wallace!w@w PRIVMSG #twitchdev :Wave')
  await expect(page.getByRole('log').getByAltText('Wave')).toBeVisible()
  await input.fill('hi wa')
  await input.press('Tab')
  await expect(input).toHaveValue('hi Wave ')
  await input.press('Tab')
  await expect(input).toHaveValue('hi Watch ')
  await input.press('Tab')
  await expect(input).toHaveValue('hi Wallace ')
  await input.press('Shift+Tab')
  await expect(input).toHaveValue('hi Watch ')
  await input.press('Escape')
  await expect(input).toHaveValue('hi wa')
  await input.fill('@wa')
  await input.press('Tab')
  await expect(input).toHaveValue('@Wallace ')
  await input.press('Tab')
  await expect(input).not.toBeFocused()
  await input.fill('🎨 :wa world')
  await input.evaluate((field: HTMLInputElement) => field.setSelectionRange(6, 6))
  await input.press('Tab')
  await expect(input).toHaveValue('🎨 Wave world')
  await input.press('Tab')
  await expect(input).toHaveValue('🎨 Watch world')
  await input.press('Tab')
  await expect(input).not.toBeFocused()
})

test('a native Twitch span appears in the guest picker and leaves when removed', async ({ page }) => {
  const { input, push } = await enter(page, false, false)
  push('@id=one;display-name=Sky;emotes=25:2-6 :sky!s@s PRIVMSG #twitchdev :🎨 Kappa')
  await expect(page.getByRole('log').getByAltText('Kappa')).toHaveAttribute('src', /emoticons\/v2\/25\//)
  const choose = page.getByRole('button', { name: 'Choose emote' })
  await choose.click()
  await page.getByLabel('Search emotes').fill('kapp')
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('Kappa ')
  await expect(input).toBeFocused()
  await input.fill('ka')
  await input.press('Tab')
  await expect(input).toHaveValue('Kappa ')
  push('@target-msg-id=one :tmi.twitch.tv CLEARMSG #twitchdev :Kappa')
  await expect(page.getByRole('log')).toContainText('Removed')
  await expect(choose).toHaveCount(0)
})

test('7TV channel aliases render in chat and both pickers, including when the first image fails', async ({ page }) => {
  const { input, push } = await enter(page, true, false, async () => {
    const headers = { 'Access-Control-Allow-Origin': '*' }
    const files = [{ name: '2x.webp' }, { name: '1x.webp' }]
    await page.route('https://7tv.io/v3/users/twitch/1', route => route.fulfill({ headers, json: {
      emote_set: { id: 'active', emote_count: 2, emotes: [] },
    } }))
    await page.route('https://7tv.io/v3/emote-sets/active', route => route.fulfill({ headers, json: { emotes: [
      { name: 'Osty', id: 'base', data: { name: 'OriginalName', host: { files } } },
      { name: 'Hat', id: 'layer', flags: 1, data: { host: { files } } },
    ] } }))
    await page.route('https://cdn.7tv.app/emote/**', route => route.request().url().endsWith('/2x.webp')
      ? route.fulfill({ status: 404 })
      : route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>' }))
  })
  push('@id=7;display-name=Sky :sky!s@s PRIVMSG #twitchdev :Osty Hat')
  const log = page.getByRole('log')
  const base = log.getByAltText('Osty')
  const layer = log.getByAltText('Hat')
  await expect(base).toHaveAttribute('title', 'Osty · 7TV')
  await expect(base).toHaveAttribute('src', 'https://cdn.7tv.app/emote/base/1x.webp')
  await expect(layer).toHaveAttribute('src', 'https://cdn.7tv.app/emote/layer/1x.webp')
  await expect.poll(() => layer.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(32)
  expect(await base.boundingBox()).toEqual(await layer.boundingBox())
  const choose = page.getByRole('button', { name: 'Choose emote' })
  const picker = page.getByRole('group', { name: 'Emotes' })
  await choose.click()
  const osty = picker.getByRole('button', { name: 'Osty', exact: true })
  await expect(osty.locator('img')).toHaveAttribute('src', /base\/1x\.webp$/)
  await picker.getByRole('button', { name: 'All emotes' }).click()
  await picker.getByRole('button', { name: '7TV', exact: true }).click()
  await expect(picker.getByRole('button', { name: 'Wave' })).toHaveCount(0)
  await osty.click()
  await expect(input).toHaveValue('Osty ')
})

test('removing a signed-in chat row drops its emote but keeps account emotes in the picker', async ({ page }) => {
  const { input, push } = await enter(page, false)
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  push('@id=one;display-name=Sky;emotes=654:2-9 :sky!s@s PRIVMSG #twitchdev :🎨 RoomWave')
  await expect(page.getByRole('log').getByAltText('RoomWave')).toBeVisible()
  const choose = page.getByRole('button', { name: 'Choose emote' })
  await choose.click()
  const picker = page.getByRole('group', { name: 'Emotes', exact: true })
  await expect(picker.getByRole('button', { name: 'Kappa', exact: true })).toBeVisible()
  await picker.getByRole('button', { name: 'RoomWave', exact: true }).click()
  await expect(input).toHaveValue('RoomWave ')
  push('@target-msg-id=one :tmi.twitch.tv CLEARMSG #twitchdev :RoomWave')
  await expect(page.getByRole('log')).toContainText('Removed')
  await choose.click()
  await expect(picker.getByRole('button', { name: 'RoomWave', exact: true })).toHaveCount(0)
  await picker.getByRole('button', { name: 'Kappa', exact: true }).click()
  await expect(input).toHaveValue('RoomWave Kappa ')
})

const manyEmotes = async (page: Page) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'fixtureReturning', true))
  const list = Array.from({ length: 400 }, (_, i) => ({ id: 'id' + i, code: 'Emote' + String(i).padStart(3, '0') }))
  await page.route('https://api.betterttv.net/3/cached/emotes/global', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' },
    json: list,
  }))
}

test('quick emotes show several rows above the draft and keep the full picker compact', async ({ page }) => {
  await manyEmotes(page)
  await page.route('https://cdn.betterttv.net/**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="56" height="56"><circle cx="28" cy="28" r="26" fill="gold"/></svg>',
  }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/live/twitchdev')
  const draft = page.getByLabel('Chat draft', { exact: true })
  const drawer = page.getByRole('group', { name: 'Emotes', exact: true })
  const grid = drawer.locator('.emote-grid')
  const open = () => page.getByRole('button', { name: 'Choose emote' }).click()
  const check = async (minimum: number) => {
    await expect(drawer).toBeInViewport({ ratio: 1 })
    await expect(draft).toBeInViewport({ ratio: 1 })
    await expect.poll(() => grid.evaluate(node => {
      const bounds = node.getBoundingClientRect()
      const buttons = [...node.querySelectorAll('button')].map(b => b.getBoundingClientRect())
      return new Set(buttons.filter(b => b.top >= bounds.top && b.bottom <= bounds.bottom).map(b => b.top)).size
    })).toBeGreaterThanOrEqual(minimum)
    expect(await drawer.evaluate(node => node.scrollWidth <= node.clientWidth &&
      node.getBoundingClientRect().bottom <= document.querySelector('.draft')!.getBoundingClientRect().top)).toBe(true)
  }
  await open()
  await check(6)
  const first = drawer.getByAltText('Emote000')
  await expect.poll(() => first.evaluate(img => img.clientHeight)).toBeGreaterThanOrEqual(34)
  await drawer.getByRole('button', { name: 'All emotes' }).click()
  await expect.poll(() => first.evaluate(img => img.clientHeight)).toBe(28)
  await drawer.getByRole('button', { name: 'Close emotes' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await open()
  await check(3)
  await page.setViewportSize({ width: 320, height: 620 })
  await check(2)
  await page.goto('/#/chat/twitchdev')
  await open()
  await check(5)
  await grid.evaluate(node => { node.scrollTop = node.scrollHeight })
  await drawer.getByRole('button', { name: 'Emote399' }).click()
  await expect(draft).toHaveValue('Emote399 ')
})

test('emote picker uses virtual infinite scroll instead of More emotes', async ({ page }) => {
  await manyEmotes(page)
  await page.goto('/#/live/twitchdev')
  await page.getByText('Sign in to chat', { exact: true }).click()
  const input = page.getByLabel('Message', { exact: true })
  await expect(input).toBeVisible()
  await page.getByRole('button', { name: 'Choose emote' }).click()
  const picker = page.getByRole('group', { name: 'Emotes', exact: true })
  await expect(picker.getByRole('button', { name: 'Emote000', exact: true })).toBeVisible()
  await expect(picker.getByRole('button', { name: 'More emotes' })).toHaveCount(0)
  const grid = picker.locator('.emote-grid')
  const topCount = await grid.locator('button').count()
  expect(topCount).toBeGreaterThan(0)
  expect(topCount).toBeLessThan(120)
  await grid.evaluate(node => { node.scrollTop = node.scrollHeight })
  const last = picker.getByRole('button', { name: 'Emote399', exact: true })
  await expect(last).toBeVisible()
  // Search, clear and return to the same offset before the browser dispatches its next scroll event.
  const counts = await picker.evaluate(async panel => {
    const field = panel.querySelector('input')!
    const grid = () => panel.querySelector<HTMLElement>('.emote-grid')!
    await new Promise(requestAnimationFrame)
    const sizes = []
    for (const value of ['Emote005', '']) {
      field.value = value
      field.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await Promise.resolve()
      sizes.push(grid().scrollHeight)
    }
    grid().scrollTop = grid().scrollHeight
    return sizes
  })
  expect(counts[0]!).toBeLessThan(counts[1]!)
  await expect(last).toBeVisible()
  const bottomCount = await grid.locator('button').count()
  expect(bottomCount).toBeLessThan(120)
  await picker.getByLabel('Search emotes').fill('Emote005')
  await expect(picker.getByRole('button', { name: 'Emote005', exact: true })).toBeVisible()
  expect(await grid.evaluate(node => node.scrollTop)).toBe(0)
  await picker.getByLabel('Search emotes').fill('')
  // Clearing the query replaces the single result before the grid can scroll again.
  await expect(picker.getByRole('button', { name: 'Emote000', exact: true })).toBeVisible()
  await grid.evaluate(node => { node.scrollTop = node.scrollHeight })
  await picker.getByRole('button', { name: 'Emote399', exact: true }).click()
  await expect(input).toHaveValue('Emote399 ')
})
