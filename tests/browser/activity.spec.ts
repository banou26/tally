import { expect, test } from '@playwright/test'
import { serve } from './fixture'

for (const trigger of ['playback ending', 'permission withdrawal', 'navigation']) {
  test('opt-in Social activity ends on ' + trigger + ' and never shares a media URL', async ({ page }) => {
    await serve(page, 'dist')
    await page.addInitScript(() => {
      Reflect.set(window, 'mediaPage', true)
      Reflect.set(window, 'socialCalls', [])
    })
    await page.route(/\/assets\/dist-[\w-]+\.js$/, route => route.fulfill({
      contentType: 'text/javascript',
      body: `export const social = {
        ask: async () => { window.socialCalls.push('ask'); return { ready: true, activity: true } },
        activity: () => ({
          set: value => window.socialCalls.push(value.link),
          end: () => window.socialCalls.push('end'),
        }),
        onAccess: fn => {
          window.withdraw = () => fn({ ready: true, activity: false })
          return () => { delete window.withdraw }
        },
      }`,
    }))
    const calls = () => page.evaluate(() => Reflect.get(window, 'socialCalls'))
    await page.goto('/#/clip/Short')
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Watch together' }).click()
    const share = page.getByRole('button', { name: 'Show this on Social' })
    const broadcasting = page.locator('.player [aria-label="Sharing activity"]')
    await expect(share).toBeVisible()
    await expect(broadcasting).toHaveCount(0)
    expect(await calls()).toEqual([])
    await share.click()
    await expect(page.getByText('Stop sharing activity')).toBeVisible()
    await page.getByText('Close', { exact: true }).click()
    await expect(broadcasting).toBeVisible({ timeout: 1500 })
    expect(await calls()).toEqual(['ask', 'https://clips.twitch.tv/Short'])
    if (trigger === 'playback ending') {
      await page.locator('.player').evaluate(surface => {
        const preview = surface.appendChild(document.createElement('video'))
        preview.className = 'break-preview'
        preview.dispatchEvent(new Event('ended'))
        preview.remove()
      })
      expect(await calls()).toEqual(['ask', 'https://clips.twitch.tv/Short'])
      await page.locator('video').evaluate((v: HTMLVideoElement) => { v.currentTime = v.duration - 0.2 })
      await expect(page.locator('video')).toHaveJSProperty('ended', true)
    } else if (trigger === 'permission withdrawal') {
      await page.evaluate(() => Reflect.get(window, 'withdraw')?.())
    } else await page.getByRole('link', { name: 'Tally home' }).click()
    await expect.poll(calls, { timeout: 1200 }).toEqual(['ask', 'https://clips.twitch.tv/Short', 'end'])
    await expect(broadcasting).toHaveCount(0)
    expect(await page.evaluate(() => Reflect.has(window, 'withdraw'))).toBe(false)
  })
}
