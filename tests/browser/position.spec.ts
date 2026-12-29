import { expect, test, type FrameLocator, type Page } from '@playwright/test'
import { reloadDocument, serve } from './fixture'

test('a timestamp change on the same recording seeks in place and keeps player settings', async ({ page }) => {
  await serve(page, 'dist')
  await page.goto('/#/video/123?t=2s')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const player = page.locator('.main-video')
  const first = await player.elementHandle()
  const at = () => player.evaluate((v: HTMLVideoElement) => v.currentTime)
  await expect.poll(at).toBeGreaterThan(2)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.getByRole('button', { name: 'Mute', exact: true }).click()
  await page.getByRole('button', { name: 'Player settings' }).click()
  await page.getByLabel('Playback speed').selectOption('1.5')
  await page.keyboard.press('Escape')
  const field = page.getByLabel('Channel or Twitch link')
  await field.fill('https://www.twitch.tv/videos/123?t=15s')
  await field.press('Enter')
  await expect(page).toHaveURL(/#\/video\/123\?t=15s$/)
  await expect.poll(at, { timeout: 2200 }).toBeCloseTo(15, 0)
  expect(await first?.evaluate(v => v.isConnected)).toBe(true)
  await expect(player).toHaveJSProperty('paused', true)
  await expect(player).toHaveJSProperty('muted', true)
  await expect(player).toHaveJSProperty('playbackRate', 1.5)
  await page.goBack()
  await expect.poll(at).toBeCloseTo(2, 0)
  await page.goForward()
  await expect.poll(at).toBeCloseTo(15, 0)
  const requested = await page.evaluate(() => Reflect.get(window, 'mediaVisits') as { pathname: string }[])
  expect(requested.filter(entry => entry.pathname === '/videos/123')).toHaveLength(1)
  expect(requested.filter(entry => entry.pathname.endsWith('/master.m3u8'))).toHaveLength(1)
})

test('a reload goes on with a recording and its chat where they were, and the address stays', async ({ page }) => {
  await serve(page, 'dist')
  const offsets: number[] = []
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = route.request().postDataJSON()
    if (query.includes('query TallyVideoComments')) offsets.push(variables.offset)
    return route.fulfill({ headers, json: { data: {} } })
  })
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await page.goto('/#/video/123?t=2s')
  const video = page.locator('.player .main-video')
  await expect(video).toHaveJSProperty('paused', false)
  await video.evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 15 })
  await expect.poll(() => page.evaluate(() => history.state?.tallySeconds)).toBe(15)
  offsets.length = 0
  await reloadDocument(page)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(15)
  expect(offsets[0]).toBe(15)
  await expect(page).toHaveURL(/#\/video\/123\?t=2s$/)
  // What breaks off later comes back where it was by then.
  await video.evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 5 })
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState)).toBeGreaterThanOrEqual(2)
  await video.evaluate((v: HTMLVideoElement) => { v.dispatchEvent(new Event('error')) })
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && Math.round(v.currentTime))).toBe(5)
})

/** Notes the second at which a page starts its recording. */
const noteStart = (page: Page) => page.addInitScript(() => {
  Reflect.set(window, 'mediaPage', true)
  document.addEventListener('loadeddata', ({ target }) => {
    if ((target as Element).matches('.main-video')) Reflect.set(window, 'startedAt', (target as HTMLVideoElement).currentTime)
  }, true)
})
const main = (view: Page | FrameLocator) => view.locator('.main-video')
const startedAt = (view: Page | FrameLocator) => main(view).evaluate(() => Reflect.get(window, 'startedAt') as number | undefined)
const stopAt = async (view: Page | FrameLocator, second: number) => {
  await expect.poll(() => startedAt(view)).toBeDefined()
  await main(view).evaluate((video: HTMLVideoElement, second) => { video.pause(); video.currentTime = second }, second)
}

test('a recording goes on where it was on the way back from another site, and a fresh link starts at its own time', async ({ page }) => {
  await serve(page)
  await noteStart(page)
  await page.goto('/#/video/123?t=2s')
  await stopAt(page, 15)
  await expect.poll(() => page.evaluate(() => history.state?.tallySeconds)).toBe(15)
  await page.goto('https://example.org/')
  await page.goBack()
  await expect.poll(() => startedAt(page)).toBeGreaterThanOrEqual(15)
  await expect(page).toHaveURL(/#\/video\/123\?t=2s$/)
  await page.goto('https://example.org/')
  await page.goto('/#/video/123?t=2s')
  await expect.poll(() => startedAt(page)).toBeLessThan(15)
})

test('the installed app goes on with a recording after a reload, which gives it a new frame, and starts another one at its own time', async ({ page }) => {
  await serve(page, 'dist')
  await noteStart(page)
  await page.route('https://fkn.app/local-test?*', route => route.fulfill({ contentType: 'text/html',
    body: '<iframe width="940" height="690" src="https://tally.test/#/video/' + new URL(route.request().url()).search.slice(1) + '"></iframe>' }))
  await page.goto('https://fkn.app/local-test?123')
  const app = page.frameLocator('iframe').first()
  await stopAt(app, 15)
  await expect.poll(() => main(app).evaluate(() => history.state?.tallySeconds)).toBe(15)
  await page.reload()
  await expect.poll(() => startedAt(app)).toBeGreaterThanOrEqual(15)
  expect(await main(app).evaluate(() => performance.getEntriesByType('navigation').map(entry => (entry as PerformanceNavigationTiming).type))).toEqual(['navigate'])
  await page.goto('https://fkn.app/local-test?456')
  await expect.poll(() => startedAt(app)).toBeLessThan(15)
})
