import { expect, test, type Locator } from '@playwright/test'
import { coBroadcast } from '../fixtures/co-stream'
import { button, open, writes } from './chat-fixture'
import { serve } from './fixture'

const insideChat = async (tool: Locator) => {
  await expect(tool).toBeVisible()
  const bounds = await tool.evaluate(node => {
    const box = node.getBoundingClientRect()
    const chat = node.closest('.chat-surface')!.getBoundingClientRect()
    const player = document.querySelector('.player')!.getBoundingClientRect()
    const overlap = Math.min(player.bottom, box.bottom) - Math.max(player.top, box.top)
    const across = Math.min(player.right, box.right) - Math.max(player.left, box.left)
    return {
      inside: box.top >= chat.top && box.bottom <= chat.bottom && box.left >= chat.left && box.right <= chat.right,
      visible: box.top >= 0 && box.bottom <= innerHeight + 1 && box.left >= 0 && box.right <= innerWidth + 1,
      overPicture: overlap > 0 && across > 0,
      fits: node.scrollWidth <= node.clientWidth,
    }
  })
  expect(bounds).toEqual({ inside: true, visible: true, overPicture: false, fits: true })
}

test('chat tools open near the button or message that launched them', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const { draft, log, push } = await open(page, { mod: true, cheer: true })
  await draft.fill('Still here')
  for (const [trigger, title] of [
    ['Chat identity', 'Chat identity'], ['Chat rules', 'Chat rules'], ['Cheer', 'Cheer'],
    ['Channel Points balance', 'Channel Points'], ['Chat settings', 'Chat settings'],
  ] as const) {
    await button(page, trigger).click()
    const dialog = page.getByRole('dialog', { name: title })
    await insideChat(dialog)
    await expect(dialog).toHaveAttribute('data-edge', trigger === 'Chat rules' ? 'top' : 'bottom')
    await page.keyboard.press('Escape')
    await expect(button(page, trigger)).toBeFocused()
  }
  push(Array.from({ length: 40 }, (_, i) => '@id=row' + i + ' :pine!p PRIVMSG #lake :Another line').join('\r\n'))
  push('@id=latest;display-name=Oak :oak!o PRIVMSG #lake :Last message')
  const last = log.getByRole('button', { name: 'Oak', exact: true })
  await last.click()
  const card = page.getByRole('dialog', { name: 'Viewer card' })
  await insideChat(card)
  await expect(card).toHaveAttribute('data-edge', 'bottom')
  await page.keyboard.press('Escape')
  await button(page, 'Mod View').click()
  await button(page, 'Moderation').click()
  const moderation = page.getByRole('dialog', { name: 'Moderation' })
  await insideChat(moderation)
  await expect(moderation).toHaveAttribute('data-edge', 'top')
  await page.keyboard.press('Escape')
  await expect(draft).toHaveValue('Still here')
  expect(await writes(page)).toEqual([])
})

for (const [width, height] of [[390, 844], [320, 580], [740, 390], [820, 620]] as const) {
  test('chat tools stay in chat and clear the picture at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height })
    const { draft } = await open(page)
    const video = await page.locator('.main-video').elementHandle()
    const settings = button(page, 'Chat settings')
    await draft.fill('Keep my draft')
    await settings.click()
    const dialog = page.getByRole('dialog', { name: 'Chat settings' })
    await insideChat(dialog)
    await expect(page.locator('.main-video')).toBeInViewport({ ratio: .99 })
    await dialog.getByLabel('Blocked words').fill('test')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(settings).toBeFocused()
    await expect(draft).toHaveValue('Keep my draft')
    await button(page, 'Choose emote').click()
    await insideChat(page.getByRole('group', { name: 'Emotes' }))
    await button(page, 'Close emotes').click()
    await draft.fill('/')
    await insideChat(page.getByRole('listbox', { name: 'Chat commands' }))
    await draft.press('Escape')
    await button(page, 'Recent chatters').click()
    await insideChat(page.getByRole('dialog', { name: 'Recent chatters' }))
    await page.keyboard.press('Escape')
    await expect(button(page, 'Recent chatters')).toBeFocused()
    expect(await video!.evaluate(node => node.isConnected)).toBe(true)
    expect(await writes(page)).toEqual([])
  })
}

test('a short phone can sign in from chat without scrolling the button away during a click', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 580 })
  await serve(page, 'dist')
  await page.addInitScript(() => { Object.assign(window, { channelPage: true, fixtureReturning: true }) })
  await page.goto('/#/live/lake')
  const signIn = button(page, 'Sign in to chat')
  await expect(signIn).toBeInViewport({ ratio: 1 })
  await signIn.click()
  await expect(page.getByLabel('Message', { exact: true })).toBeVisible()
  await expect(button(page, 'Chat settings')).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => scrollY)).toBe(0)
  await button(page, 'More channel options').click()
  await expect(button(page, 'Copy Tally link')).toBeVisible()
})

test('chat settings fit the first phone screen even with channel actions and a long title', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Object.assign(window, { channelPage: true, catalogPage: true, fixtureReturning: true })
    sessionStorage.setItem('tally.reconnect', '1')
  })
  const user = coBroadcast()
  user.stream.title = 'A long channel title '.repeat(6).trim()
  await page.route('https://gql.twitch.tv/gql', route => route.fulfill({ json: { data: { user } },
    headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' } }))
  await page.goto('/#/live/studio')
  await expect(page.locator('.stream-title')).toHaveText(user.stream.title)
  await expect(page.getByLabel('Message', { exact: true })).toBeVisible()
  await expect(button(page, 'Chat settings')).toBeInViewport({ ratio: 1 })
  await expect(button(page, 'Chat')).toBeInViewport({ ratio: 1 })
})

test('replay tools stay inside chat on both sides and in phone theater', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await page.goto('/#/video/123')
  const toggle = button(page, 'Chat settings')
  const dialog = page.getByRole('dialog', { name: 'Chat settings' })
  await toggle.click()
  await insideChat(dialog)
  await dialog.getByLabel('Chat on the left').check()
  await insideChat(dialog)
  await dialog.getByLabel('Theater mode', { exact: true }).check()
  await page.setViewportSize({ width: 390, height: 700 })
  await insideChat(dialog)
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(toggle).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('.topbar')).toBeVisible()
  await toggle.click()
  await insideChat(dialog)
})
