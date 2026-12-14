import { expect, test } from '@playwright/test'
import { serve } from './fixture'

const cdn = 'https://d2nvs31859zcd8.cloudfront.net/'

test('VOD scrubber renders storyboard thumbnails across positions and Share offers current timestamp link', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'mediaPage', true)
    Reflect.set(window, 'clipboardText', '')
    Reflect.set(window, 'storyboardSpec', [
      {
        quality: 'high',
        width: 220,
        height: 124,
        cols: 5,
        rows: 10,
        interval: 2,
        count: 15,
        images: ['321-high-0.jpg'],
      },
    ])
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { Reflect.set(window, 'clipboardText', text) } },
    })
  })

  await page.route(cdn + 'storyboards/321-high-0.jpg', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="1240"/>',
  }))
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query } = req.postDataJSON() as { query: string }
    if (query.includes('query TallyVideo(')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            video: {
              id: '321',
              title: 'Morning Sketch',
              lengthSeconds: 24,
              viewCount: 500,
              publishedAt: '2026-01-10T12:00:00Z',
              seekPreviewsURL: cdn + 'storyboards/321-info.json',
              game: { displayName: 'Art', slug: 'art' },
              owner: { id: '1', login: 'studio', displayName: 'Studio', roles: {} },
            },
            badges: [],
          },
        },
      })
    }
    return route.fulfill({ headers, json: { data: {} } })
  })

  await page.goto('/#/video/321')
  const video = page.locator('.player video')
  await expect(video).toBeVisible()
  await expect.poll(() => video.evaluate(v => (v as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2)

  const slider = page.getByLabel('Playback position', { exact: true })
  await expect(slider).toBeEnabled()
  const box = (await slider.boundingBox())!

  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2)
  const preview = page.locator('.seek-preview')
  await expect(preview).toBeVisible()
  const img = preview.locator('img')
  await expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
  await expect(img).toHaveAttribute('src', cdn + 'storyboards/321-high-0.jpg')
  const firstTransform = await img.evaluate(el => el.style.transform)

  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2)
  const secondTransform = await img.evaluate(el => el.style.transform)
  expect(secondTransform).not.toBe(firstTransform)

  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 12 })
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const copyTimed = page.getByRole('button', { name: 'Copy link at 0:12', exact: true })
  await expect(copyTimed).toBeVisible()
  await copyTimed.click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'clipboardText'))).toBe('https://tally.fkn.app/#/video/321?t=12s')
})
