import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serveChannels } from './fixture'

const video = (page: Page) => page.locator('.main-video')
const player = (page: Page) => page.getByRole('region', { name: 'Tally player' })
const volume = (page: Page) => page.getByLabel('Volume', { exact: true })
const starts = (page: Page) => page.evaluate(() => Reflect.get(window, 'audioStarts') as { volume: number, muted: boolean }[])
const choose = async (page: Page, login: string) => {
  const { length } = await starts(page)
  await page.locator('.rail-row[href="#/live/' + login + '"]').click()
  await expect.poll(async () => (await starts(page)).length).toBe(length + 1)
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await serveChannels(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'channelPage', true)
    const starts: { volume: number, muted: boolean }[] = []
    Reflect.set(window, 'audioStarts', starts)
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      if (this.paused) starts.push({ volume: this.volume, muted: this.muted })
      return play.call(this)
    }
  })
  await page.goto('/#/live/twitchdev')
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
})

test('every new channel starts with the chosen volume and mute before its first play call', async ({ page }) => {
  expect(await page.evaluate(() => [localStorage.getItem('tally.prefs'), sessionStorage.length])).toEqual([null, 0])
  await volume(page).fill('0.06')
  await page.getByRole('button', { name: 'Mute', exact: true }).click()
  await choose(page, 'turtlesandchill')
  await expect(video(page)).toHaveJSProperty('muted', true)
  await expect(video(page)).toHaveJSProperty('volume', 0.06)
  expect((await starts(page)).slice(1)).toEqual([{ muted: true, volume: 0.06 }])
  await player(page).press('m')
  await choose(page, 'bobross')
  await expect(video(page)).toHaveJSProperty('volume', 0.06)
  await expect(video(page)).toHaveJSProperty('muted', false)
  expect(await page.evaluate(() => [JSON.parse(localStorage.getItem('tally.prefs')!), sessionStorage.length])).toEqual([{ volume: 0.06, audible: 0.06 }, 0])
  // Only a page that opens has a new video, with the sound of a new one.
  await page.reload()
  await expect.poll(() => starts(page)).toEqual([{ volume: 0.06, muted: false }])
})

test('unmuting after turning the slider to zero restores the previous level across Browse', async ({ page }) => {
  await volume(page).fill('0.21')
  await volume(page).fill('0')
  await page.getByRole('link', { name: 'Tally home' }).click()
  await page.locator('.tile[href="#/live/bobross"]').click()
  await expect(video(page)).toHaveJSProperty('muted', true)
  await expect(volume(page)).toHaveValue('0')
  await page.getByRole('button', { name: 'Unmute', exact: true }).click()
  await expect(video(page)).toHaveJSProperty('volume', 0.21)
  await expect(video(page)).toHaveJSProperty('muted', false)
})

test('scrolling or pressing down while muted stays silent and an increase starts from zero', async ({ page }) => {
  await player(page).press('m')
  await volume(page).dispatchEvent('wheel', { deltaY: 100 })
  await expect(video(page)).toHaveJSProperty('muted', true)
  await player(page).press('ArrowDown')
  await expect(video(page)).toHaveJSProperty('muted', true)
  await player(page).press('ArrowUp')
  await expect(video(page)).toHaveJSProperty('muted', false)
  await expect(video(page)).toHaveJSProperty('volume', 0.05)
  await volume(page).dispatchEvent('wheel', { deltaY: -100 })
  await expect(video(page)).toHaveJSProperty('volume', 0.1)
  await choose(page, 'bobross')
  await expect(video(page)).toHaveJSProperty('volume', 0.1)
})
