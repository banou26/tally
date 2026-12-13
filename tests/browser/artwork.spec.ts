import { expect, test } from '@playwright/test'
import { serve } from './fixture'
import { cdn, image, pages } from '../fixtures/following'

// Setting src can start a request before the remaining image attributes are applied.
test('Following loads channel avatars, live previews and recording thumbnails without a referrer', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(data => {
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'fixturePages', data)
    sessionStorage.setItem('tally.reconnect', '1')
  }, pages)
  const requests: { url: string, referrer?: string }[] = []
  await page.route(cdn + '/**', route => {
    const request = route.request()
    // The generated account page loads its own images. Check only the copies rendered by Tally.
    if (request.frame() === page.mainFrame()) requests.push({ url: request.url(), referrer: request.headers().referer })
    return route.fulfill({ contentType: 'image/svg+xml', headers: { 'Cache-Control': 'no-store' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"/>' })
  })
  await page.goto('/#/following')
  await page.locator('main .following-video img').first().scrollIntoViewIfNeeded()
  const artwork = [image('studio'), cdn + '/cover.jpg', cdn + '/recording.jpg']
  await expect.poll(() => requests.map(r => r.url)).toEqual(expect.arrayContaining(artwork))
  expect(requests.filter(r => r.referrer !== undefined)).toEqual([])
})
