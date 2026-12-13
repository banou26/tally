import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serve } from './fixture'

const open = async (page: Page) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/twitchdev')
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
}
const player = (page: Page) => page.getByRole('region', { name: 'Tally player' })
const video = (page: Page) => page.locator('.player video')
const settings = (page: Page) => page.getByRole('button', { name: 'Player settings' })
type Scroll = Pick<WheelEventInit, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'deltaX' | 'deltaY' | 'deltaMode'>
const scroll = (page: Page, options: Scroll) => video(page).evaluate((v, init) =>
  v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })), options)

test('turning click and wheel controls off leaves autoplay, keyboard controls and ordinary scrolling intact', async ({ page }) => {
  await open(page)
  const original = await video(page).elementHandle()
  await settings(page).click()
  const click = page.getByLabel('Click video to play or pause')
  const wheel = page.getByLabel('Scroll to adjust volume')
  await expect(click).toBeFocused()
  await expect(click).toBeChecked()
  await expect(wheel).toBeChecked()
  await click.uncheck()
  await wheel.uncheck()
  await page.keyboard.press('Escape')
  await expect(settings(page)).toBeFocused()
  expect(await scroll(page, { deltaY: 100 })).toBe(true)
  await video(page).click()
  await expect(video(page)).toHaveJSProperty('paused', false)
  await expect(video(page)).toHaveJSProperty('volume', 1)
  expect(await original?.evaluate(node => node.isConnected)).toBe(true)
  await player(page).press('k')
  await expect(video(page)).toHaveJSProperty('paused', true)
  await player(page).press('ArrowDown')
  await expect(video(page)).toHaveJSProperty('volume', 0.95)
  await page.locator('.rail-row[href="#/live/bobross"]').click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev', 'bobross'])
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  await video(page).click()
  await expect(video(page)).toHaveJSProperty('paused', false)
  await settings(page).click()
  await expect(click).not.toBeChecked()
  await expect(wheel).not.toBeChecked()
  await click.check()
  await page.keyboard.press('Escape')
  await video(page).click()
  await expect(video(page)).toHaveJSProperty('paused', true)
})

test('scroll volume leaves zoom and horizontal scroll alone and groups small trackpad deltas', async ({ page }) => {
  await open(page)
  for (const init of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { deltaX: 140 }]) {
    expect(await scroll(page, { deltaY: 100, ...init })).toBe(true)
  }
  expect(await scroll(page, { deltaY: 2 })).toBe(false)
  await expect(video(page)).toHaveJSProperty('volume', 1)
  expect(await scroll(page, { deltaY: 60 })).toBe(false)
  await expect(video(page)).toHaveJSProperty('volume', 0.95)
  expect(await scroll(page, { deltaMode: 1, deltaY: -3 })).toBe(false)
  await expect(video(page)).toHaveJSProperty('volume', 1)
})

test('a click in the player menu keeps it open until focus leaves the group', async ({ page }) => {
  await open(page)
  await settings(page).click()
  const group = page.getByRole('group', { name: 'Playback options' })
  await group.click({ position: { x: 3, y: 3 } })
  await expect(settings(page)).toHaveAttribute('aria-expanded', 'true')
  await page.getByText('Click video to play or pause', { exact: true }).click()
  await expect(page.getByLabel('Click video to play or pause')).not.toBeChecked()
  await page.getByLabel('Channel or Twitch link').focus()
  await expect(group).toHaveCount(0)
})

test.describe('touch controls', () => {
  test.use({ hasTouch: true })
  test('a tap on a quiet picture wakes controls before a second tap pauses', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 820 })
    await open(page)
    const bar = page.locator('.controls')
    await expect(bar).toHaveAttribute('data-quiet', 'true')
    await video(page).tap()
    await expect(bar).not.toHaveAttribute('data-quiet', 'true')
    await expect(video(page)).toHaveJSProperty('paused', false, { timeout: 1000 })
    await video(page).tap()
    await expect(video(page)).toHaveJSProperty('paused', true, { timeout: 1000 })
  })
  test('stationary taps reveal hidden controls without pausing when click is off', async ({ page }) => {
    await serve(page)
    await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
    await page.goto('/#/video/123')
    await settings(page).tap()
    await page.getByLabel('Click video to play or pause').uncheck()
    await settings(page).tap()
    await video(page).tap()
    const bar = page.locator('.controls')
    for (let i = 0; i < 2; i++) {
      await expect(bar).toHaveAttribute('data-quiet', 'true')
      await video(page).tap()
      await expect(bar).not.toHaveAttribute('data-quiet', 'true', { timeout: 1000 })
      await expect(video(page)).toHaveJSProperty('paused', false)
    }
  })
})

test('theater startup applies to each new selection and allows a temporary exit', async ({ page }) => {
  await open(page)
  const automatic = page.getByLabel('Start in theater mode')
  const theater = page.getByRole('button', { name: 'Theater mode', exact: true })
  const rail = page.getByRole('navigation', { name: 'Channels' })
  const next = async (login: string) => {
    const input = page.getByLabel('Channel or Twitch link')
    await input.fill(login)
    await input.press('Enter')
    await expect(page.getByRole('heading', { name: login, exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  }
  await settings(page).click()
  await expect(automatic).not.toBeChecked()
  await automatic.check()
  await page.keyboard.press('Escape')
  await next('bobross')
  await expect(theater).toHaveAttribute('aria-pressed', 'true')
  await expect(rail).toHaveCount(0)
  await theater.click()
  await expect(rail).toBeVisible()
  await next('turtlesandchill')
  await expect(theater).toHaveAttribute('aria-pressed', 'true')
  await settings(page).click()
  await automatic.uncheck()
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('Channel or Twitch link')).toBeHidden()
  await page.keyboard.press('Escape')
  await next('twitchdev')
  await expect(theater).toHaveAttribute('aria-pressed', 'false')
  await expect(rail).toBeVisible()
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
})

test('narrow players keep the Go live row and the live preferences in view after rewind', async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 680 })
  await open(page)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.getByLabel('Rewind up to 10 seconds').click()
  await expect(page.getByRole('button', { name: 'Go live', exact: true })).toBeVisible()
  await settings(page).click()
  const menu = page.getByRole('group', { name: 'Playback options' })
  for (const width of [280, 320, 375, 821]) {
    await page.setViewportSize({ width, height: 680 })
    await expect.poll(() => player(page).evaluate(el => {
      const bounds = el.getBoundingClientRect()
      return Array.from(el.querySelectorAll('.control-row button')).every(button => {
        const rect = button.getBoundingClientRect()
        return !rect.width || (rect.left >= bounds.left && rect.right <= bounds.right)
      })
    })).toBe(true)
    await expect(menu).toBeInViewport()
    expect(await menu.evaluate(el => el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight)).toBe(true)
  }
})
