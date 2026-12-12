import { expect, test } from '@playwright/test'
import { serve } from './fixture'

for (const dir of ['build', 'dist']) {
  test(dir + ' opens a direct video from the header without a channel or public link', async ({ page }) => {
    await serve(page, dir)
    await page.goto('/')
    const field = page.getByRole('textbox', { name: /Channel or Twitch link/ })
    const open = async (url: string) => {
      await field.fill(url)
      await field.press('Enter')
    }
    const player = page.getByRole('region', { name: 'Tally player' })
    const video = player.locator('video')
    const frames = () => video.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames)
    await open('https://media.test/tiles.mp4?example=unsaved')
    await expect(player).toBeVisible()
    await expect.poll(frames).toBeGreaterThan(4)
    await expect(field).toHaveValue('')
    await expect(page.locator('iframe, .external, .chat')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'MP4 video' })).toBeVisible()
    expect(page.url()).toBe('https://tally.test/')
    expect(await page.title()).not.toContain('media.test')
    const requests = () => page.evaluate(() => Reflect.get(window, 'mediaVisits') as { hostname: string }[])
    expect((await requests()).every(v => v.hostname === 'media.test')).toBe(true)
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
    await page.getByRole('button', { name: 'Watch together' }).click()
    await expect(page.getByRole('button', { name: 'Show this on Social' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    const first = await video.elementHandle()
    await open('https://media.test/master.m3u8')
    await expect(page.getByRole('heading', { name: 'HLS stream' })).toBeVisible()
    await expect.poll(frames).toBeGreaterThan(4)
    await page.getByRole('button', { name: 'Player settings' }).click()
    await expect(page.getByLabel('Quality')).toBeVisible()
    expect(await first?.evaluate(v => (v as HTMLVideoElement).paused && !v.getAttribute('src'))).toBe(true)
    await page.getByRole('link', { name: 'Browse', exact: true }).click()
    await expect(player).toHaveCount(0)
    await expect(page.locator('main.discovery')).toBeVisible()
  })
}

test('switching from a channel to a direct URL preserves only the public channel in browser history', async ({ page }) => {
  await serve(page)
  await page.goto('/#/live/twitchdev')
  await expect(page.getByRole('log')).toBeVisible()
  await expect(page).toHaveTitle('twitchdev · Tally')
  await page.evaluate(() => {
    const firstRender = new MutationObserver(() => {
      if (document.querySelector('h1')?.textContent !== 'MP4 video') return
      Reflect.set(window, 'firstMediaTitle', document.title)
      firstRender.disconnect()
    })
    firstRender.observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  const field = page.getByRole('textbox', { name: /Channel or Twitch link/ })
  await field.fill('https://media.test/tiles.mp4?example=unsaved')
  await field.press('Enter')
  await expect(page.getByRole('heading', { name: 'MP4 video' })).toBeVisible()
  await expect(page.locator('.chat')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'firstMediaTitle'))).toBe('MP4 video · Tally')
  expect(await page.evaluate(() => JSON.stringify([location.href, history.state, document.title]))).not.toMatch(/media\.test|unsaved|twitchdev/)
  await page.goBack()
  await expect(page).toHaveURL(/#\/live\/twitchdev$/)
  await expect(page.getByRole('log')).toBeVisible()
  await page.goForward()
  await expect(page.locator('main.discovery')).toBeVisible()
  await expect(page.locator('video')).toHaveCount(0)
})
