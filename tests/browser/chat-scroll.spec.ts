import { expect, test, type Locator } from '@playwright/test'
import { button, open } from './chat-fixture'

const lines = (start: number, count: number) => Array.from({ length: count }, (_, index) => {
  const i = start + index
  return '@id=row' + i + ';user-id=81 :sky!s PRIVMSG #lake :Line ' + i + (i === 30 ? ' longer'.repeat(30) : '')
}).join('\r\n')

const offset = (line: Locator) => line.evaluate(el =>
  el.getBoundingClientRect().top - el.closest('[role=log]')!.getBoundingClientRect().top)

for (const reverse of [false, true]) {
  test('hover holds a visible row at the 300-message limit with newest at the ' + (reverse ? 'top' : 'bottom'), async ({ page }) => {
    await page.addInitScript(reverse => {
      if (window === window.top) localStorage.setItem('tally.prefs', JSON.stringify({ chat: { reverse, pauseHover: true } }))
    }, reverse)
    const { log, push } = await open(page)
    await page.mouse.move(10, 10)
    push(lines(0, 300))
    const row = log.getByText('Line 296', { exact: true })
    await expect(row).toBeInViewport()
    await expect(log.locator('.chat-text').first()).toHaveText(reverse ? 'Line 299' : 'Line 0')
    await log.hover()
    const before = await offset(row)
    push(lines(300, 35))
    const newest = log.getByText('Line 334', { exact: true })
    await expect(newest).toBeAttached()
    await expect(log.locator('.chat-text')).toHaveCount(300)
    await expect(log.getByText('Line 34', { exact: true })).toHaveCount(0)
    await expect(newest).not.toBeInViewport()
    expect(Math.abs(await offset(row) - before)).toBeLessThan(1.1)
    await page.mouse.move(10, 10)
    await expect(newest).toBeInViewport()
    await expect(button(page, 'Jump to latest')).toHaveCount(0)
  })
}

test('manual scrolling holds a search result through moderation and still jumps to the latest match', async ({ page }) => {
  const { log, push } = await open(page)
  push(lines(0, 120))
  await button(page, 'Search messages').click()
  const search = page.getByRole('searchbox', { name: 'Search messages' })
  await search.fill('Line')
  const row = log.getByText('Line 64', { exact: true })
  await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const jump = button(page, 'Jump to latest')
  await expect(jump).toBeVisible()
  const before = await offset(row)
  push('@target-msg-id=row30 :tmi.twitch.tv CLEARMSG #lake :Line 30')
  await expect(log.locator('.chat-text')).toHaveCount(119)
  push(lines(120, 10))
  const newest = log.getByText('Line 129', { exact: true })
  await expect(newest).toBeAttached()
  await expect(newest).not.toBeInViewport()
  expect(Math.abs(await offset(row) - before)).toBeLessThan(1.1)
  await expect(search).toBeFocused()
  await jump.click()
  await expect(newest).toBeInViewport()
  await expect(search).toHaveValue('Line')
})

test('activity feed keys scroll the feed and leave playback and volume alone', async ({ page }) => {
  const { push } = await open(page)
  const player = page.getByRole('region', { name: 'Tally player' })
  const video = player.locator('video.main-video')
  await expect(video).toHaveJSProperty('paused', false)
  push(Array.from({ length: 24 }, (_, i) => '@id=c' + i + ';bits=10 :sky!s PRIVMSG #lake :Cheer10').join('\r\n'))
  await button(page, 'Activity feed').click()
  const activity = page.getByRole('region', { name: 'Activity feed' })
  await expect(activity.getByRole('listitem')).toHaveCount(24)
  // WebKit scrolls while the key is held. An immediate keyup can precede the first frame.
  await activity.press('ArrowDown', { delay: 110 })
  await expect.poll(() => activity.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await expect(video).toHaveJSProperty('volume', 1)
  await activity.press('Space')
  await expect(activity).toBeFocused()
  await expect(video).toHaveJSProperty('paused', false)
  await player.press('ArrowDown')
  await expect(video).toHaveJSProperty('volume', 0.95)
})
