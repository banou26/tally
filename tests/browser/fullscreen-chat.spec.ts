import { expect, test, type Page } from '@playwright/test'
import { button, open, writes } from './chat-fixture'
import { choose, serve, slowEnd } from './fixture'

const player = (page: Page) => page.locator('section.player')
const enter = async (page: Page) => {
  await player(page).hover()
  await button(page, 'Fullscreen').click()
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.matches('.player'))).toBe(true)
}
const exit = async (page: Page) => {
  await player(page).hover({ position: { x: 60, y: 140 } })
  await button(page, 'Exit fullscreen').click()
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false)
}

test('fullscreen chat brings the existing live room, draft, tools and moderation into the player', async ({ page }) => {
  const { log, draft, push } = await open(page)
  test.skip(!await page.evaluate(() => document.fullscreenEnabled), 'Fullscreen API unavailable')
  await draft.fill('Keep this in the room')
  const video = page.locator('video.main-video')
  const original = await Promise.all([log.elementHandle(), draft.elementHandle(), video.elementHandle()])
  await enter(page)
  const panel = player(page).getByRole('complementary', { name: 'Stream chat' })
  await expect(panel).toHaveCount(0)
  await button(page, 'Show fullscreen chat').click()
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('log').getByAltText('Kappa')).toBeVisible()
  await expect(panel.getByLabel('Message', { exact: true })).toHaveValue('Keep this in the room')
  await expect(page.locator('.messages[role=log]')).toHaveCount(1)
  await panel.getByRole('button', { name: 'Chat settings' }).click()
  await expect(panel.locator('.chat-panel')).toBeVisible()
  await panel.getByLabel('Chat on the left').check()
  await panel.getByRole('button', { name: 'Done' }).click()
  await expect.poll(async () => (await panel.boundingBox())?.x).toBe(0)
  push('@id=next;user-id=21 :fern!f PRIVMSG #lake :In fullscreen')
  await expect(panel).toContainText('In fullscreen')
  push('@target-msg-id=next :tmi.twitch.tv CLEARMSG #lake :Deleted')
  await expect(panel).not.toContainText('In fullscreen')
  await panel.getByRole('button', { name: 'Hide chat' }).click()
  await expect(panel).toHaveCount(0)
  await button(page, 'Show fullscreen chat').click()
  await exit(page)
  await expect(page.locator('.watch > aside.chat')).toBeVisible()
  await expect(draft).toHaveValue('Keep this in the room')
  await expect(video).toHaveJSProperty('paused', false)
  for (const node of original) expect(await node!.evaluate(v => v.isConnected)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['lake'])
  expect(await writes(page)).toEqual([])
})

test('fullscreen chat stays clear of the picture and controls, independent of the normal chat toggle', async ({ page }) => {
  await serve(page, 'dist')
  await slowEnd(page)
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await choose(page, { showChat: false })
  await page.goto('/#/live/twitchdev')
  test.skip(!await page.evaluate(() => document.fullscreenEnabled), 'Fullscreen API unavailable')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  for (const [width, height] of [[1440, 900], [820, 440], [390, 844], [320, 580]] as const) {
    await page.setViewportSize({ width, height })
    await enter(page)
    if (width === 1440) await button(page, 'Show fullscreen chat').click()
    await expect(player(page).locator('.chat .chat-surface')).toBeVisible()
    await expect.poll(() => player(page).evaluate(node => {
      const box = (selector: string) => node.querySelector(selector)!.getBoundingClientRect()
      const picture = box('.main-video'), chat = box('aside.chat'), controls = box('.controls')
      const send = box('.compose'), trigger = box('.fullscreen-chat-toggle')
      return {
        clear: picture.width > 0 && picture.height > 0 &&
          (chat.right <= picture.left + 1 || chat.left >= picture.right - 1 || chat.top >= picture.bottom - 1),
        fits: chat.left >= 0 && chat.right <= innerWidth + 1 && chat.bottom <= controls.top + 1,
        input: send.height > 0 && send.bottom <= chat.bottom + 1,
        toggle: trigger.width > 0 && trigger.right <= innerWidth && controls.bottom <= innerHeight + 1,
      }
    }), { message: width + 'x' + height }).toEqual({ clear: true, fits: true, input: true, toggle: true })
    await exit(page)
    await expect(page.locator('.watch > aside.chat')).toBeHidden()
  }
  await enter(page)
  await expect(player(page).locator('.chat')).toBeVisible()
  await button(page, 'Hide fullscreen chat').click()
  await expect(player(page).locator('.chat')).toHaveCount(0)
  await exit(page)
  await expect(button(page, 'Show chat')).toBeVisible()
})

test('the fullscreen composer remains above a phone keyboard and releases the room on navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { draft } = await open(page)
  test.skip(!await page.evaluate(() => document.fullscreenEnabled), 'Fullscreen API unavailable')
  await enter(page)
  await button(page, 'Show fullscreen chat').click()
  await draft.fill('Draft above keyboard')
  const resize = (height: number) => page.evaluate(height => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { configurable: true, value: height })
    viewport.dispatchEvent(new Event('resize'))
  }, height)
  await resize(428)
  await expect.poll(() => draft.evaluate(node => {
    const { top, bottom } = node.closest('.compose')!.getBoundingClientRect()
    return top > 0 && bottom <= 428
  })).toBe(true)
  await resize(844)
  await expect(draft).toHaveValue('Draft above keyboard')
  await page.evaluate(() => { location.hash = '#/live/leaves' })
  await expect(page.locator('aside.chat')).toHaveCount(1)
  await expect(page.locator('.player:fullscreen > aside.chat .compose input')).toHaveValue('')
  await expect(page.getByRole('log')).not.toContainText('My message')
})
