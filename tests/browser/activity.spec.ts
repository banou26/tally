import { expect, test } from '@playwright/test'
import { serve } from './fixture'
import { allow, calls, flip, shareSwitch, sharingIcon, shown, stubSocial, tellSocial } from './social'

for (const trigger of ['playback ending', 'permission withdrawal', 'navigation', 'the switch']) {
  test('opt-in Social activity ends on ' + trigger + ' and never shares a media URL', async ({ page }) => {
    await serve(page, 'dist')
    await page.addInitScript(() => { Reflect.set(window, 'mediaPage', true) })
    const loads = await stubSocial(page, { ready: true, activity: false })
    const links = async () => (await shown(page)).map(activity => activity && activity.link)
    await page.goto('/#/clip/Short')
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
    expect(loads()).toBe(0)
    await page.getByRole('button', { name: 'Watch together' }).click()
    await expect(shareSwitch(page)).toBeEnabled()
    expect(await calls(page)).toEqual([])
    await flip(shareSwitch(page), true)
    expect((await calls(page)).filter(call => call.type !== 'end')).toEqual([{ type: 'ask', payload: { activity: true } }])
    await expect(sharingIcon(page)).toHaveCount(0)
    await allow(page)
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(sharingIcon(page)).toBeVisible({ timeout: 1500 })
    expect(await links()).toEqual(['https://clips.twitch.tv/Short'])
    if (trigger === 'playback ending') {
      await page.locator('.player').evaluate(surface => {
        const preview = surface.appendChild(document.createElement('video'))
        preview.className = 'break-preview'
        preview.dispatchEvent(new Event('ended'))
        preview.remove()
      })
      expect(await links()).toEqual(['https://clips.twitch.tv/Short'])
      await page.locator('.main-video').evaluate((v: HTMLVideoElement) => { v.currentTime = v.duration - 0.2 })
      await expect(page.locator('.main-video')).toHaveJSProperty('ended', true)
    } else if (trigger === 'permission withdrawal') {
      await tellSocial(page, { activity: false })
    } else if (trigger === 'navigation') {
      await page.getByRole('link', { name: 'Tally home' }).click()
    } else {
      await page.getByRole('button', { name: 'Manage shared activity' }).click()
      await flip(shareSwitch(page), false)
      await expect.poll(async () => (await calls(page)).at(-1)).toEqual({ type: 'end' })
    }
    await expect.poll(async () => (await links()).at(-1), { timeout: 1200 }).toBeNull()
    expect(new Set(await links())).toEqual(new Set(['https://clips.twitch.tv/Short', null]))
    await expect(sharingIcon(page)).toHaveCount(0)
    if (trigger !== 'permission withdrawal') return
    await page.getByRole('button', { name: 'Watch together' }).click()
    await expect(page.getByRole('button', { name: 'Allow it on Social.' })).toBeVisible()
  })
}
