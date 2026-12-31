import { expect, test, type Page } from '@playwright/test'
import { choose, movableClock, serve } from './fixture'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const story = (page: Page) => page.getByRole('dialog', { name: 'Stories', exact: true })
const played = (page: Page) => page.evaluate(() => Reflect.get(window, 'storyClicks') ?? 0)
const entry = (page: Page) => page.getByRole('navigation', { name: 'Channels', exact: true }).getByRole('button', { name: 'Open stories' })

const setup = async (page: Page, mode = 'new') => {
  await serve(page, 'dist')
  await page.addInitScript(mode => {
    Object.assign(window, {
      fixtureReturning: true, channelPage: true, storyCase: mode,
      accountRail: '<nav><div class="storiesLeftNavSection--example"><button><div aria-label="' +
        (mode === 'seen' ? 'No new stories' : '2 channels with unread Stories') +
        '"><div aria-label="Open stories"><p title="Open stories">Open stories</p></div></div></button></div></nav>',
    })
    sessionStorage.setItem('tally.reconnect', '1')
  }, mode)
  await page.goto('/#/live/studio')
  await expect(button(page, 'Unfollow')).toBeEnabled()
  await expect(entry(page)).toBeVisible({ timeout: 1200 })
}

test('opening Stories suspends watch time without replacing the live player', async ({ page }) => {
  await setup(page)
  await button(page, 'Settings').click()
  await page.getByRole('switch', { name: 'Watch time and Drops' }).click()
  await page.keyboard.press('Escape')
  const tracker = page.locator('.watch-clock')
  await expect(tracker).toHaveAttribute('data-tracking', 'playing')
  const original = (await page.locator('.main-video').elementHandle())!
  await entry(page).click()
  await expect(page.frameLocator('iframe[title="Stories viewer"]').getByText('Painting day')).toBeVisible()
  await expect(tracker).toHaveAttribute('data-tracking', 'paused')
  await button(page, 'Close stories').click()
  await expect(tracker).toHaveAttribute('data-tracking', 'playing')
  expect(await original.evaluate(node => node.isConnected)).toBe(true)
})

test('stories are opt-in, open once inside Tally and close back onto the same live video', async ({ page }) => {
  await setup(page)
  const current = await page.locator('.main-video').elementHandle()
  const before = await current!.evaluate(v => (v as HTMLVideoElement).muted)
  expect(await played(page)).toBe(0)
  await entry(page).hover()
  await expect(page.getByRole('tooltip')).toContainText('New stories')
  await entry(page).click()
  await expect(story(page)).toBeVisible()
  const frame = page.frameLocator('iframe[title="Stories viewer"]')
  await expect(frame.getByText('Painting day')).toBeVisible()
  await expect(page.locator('.main-video')).toHaveJSProperty('muted', true)
  await frame.getByRole('button', { name: 'Next story' }).click()
  await expect(frame.getByText('Lake study')).toBeVisible()
  await button(page, 'Close stories').click()
  await expect(story(page)).toHaveCount(0)
  await expect(page.getByTitle('Stories viewer')).toHaveCount(0)
  await expect(entry(page)).toBeFocused()
  expect(await played(page)).toBe(1)
  expect(await current!.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  await expect(page.locator('.main-video')).toHaveJSProperty('muted', before)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['studio'])
  expect(page.context().pages()).toHaveLength(1)
})

test('the stream is silent while a story plays, also in native picture in picture', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native video PiP requires Chromium in this suite')
  await choose(page, { overScreen: { enabled: true } })
  await setup(page)
  await page.locator('.player').hover()
  await button(page, 'Picture in picture').click()
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.className)).toBe('pip-mirror')
  expect(page.context().pages()).toHaveLength(1)
  const main = page.locator('.main-video')
  await expect(main).toHaveJSProperty('muted', false)
  await entry(page).click()
  await expect(page.frameLocator('iframe[title="Stories viewer"]').getByText('Painting day')).toBeVisible()
  await expect(main).toHaveJSProperty('muted', true)
  await button(page, 'Close stories').click()
  await expect(main).toHaveJSProperty('muted', false)
})

test('a no-new-stories hint still lets viewers open existing stories, and the viewer close dismisses Tally', async ({ page }) => {
  await setup(page, 'seen')
  await entry(page).focus()
  await expect(page.getByRole('tooltip')).toContainText('No new stories')
  await entry(page).press('Enter')
  const frame = page.frameLocator('iframe[title="Stories viewer"]')
  await expect(frame.getByText('Painting day')).toBeVisible()
  await frame.getByRole('button', { name: 'Close viewer' }).click()
  await expect(story(page)).toHaveCount(0)
  expect(await played(page)).toBe(1)
})

test('the signed-in Following page can finish without listing any stories', async ({ page }) => {
  await setup(page, 'not-listed')
  await entry(page).click()
  await expect(story(page).getByText('No stories right now.')).toBeVisible()
  await expect(page.getByTitle('Stories viewer')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.has(window, 'storyPermission'))).toBe(false)
  expect(await played(page)).toBe(0)
  await button(page, 'Close stories').click()
  await expect(entry(page)).toBeFocused()
})

test('a delayed Stories control can still open after the rest of the signed-in navigation', async ({ page }) => {
  await setup(page, 'late')
  await entry(page).click()
  const viewer = page.frameLocator('iframe[title="Stories viewer"]')
  await expect(viewer.getByText('Painting day')).toBeVisible()
  await button(page, 'Close stories').click()
  expect(await played(page)).toBe(1)
})

test('the channel Stories carousel opens only on a story page, then closes back to the current stream', async ({ page }) => {
  await setup(page, 'carousel')
  const video = await page.locator('.main-video').elementHandle()
  await entry(page).click()
  await expect(story(page).locator('.story-document[data-ready]')).toBeVisible({ timeout: 3000 })
  const frame = page.frameLocator('iframe[title="Stories viewer"]')
  await frame.getByRole('button', { name: 'Next story' }).click()
  await expect(frame.getByText('Lake study')).toBeVisible()
  await frame.getByRole('button', { name: 'Close viewer' }).click()
  await expect(story(page)).toHaveCount(0)
  expect(await video!.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  expect(await played(page)).toBe(1)
})

test('an ordinary channel URL cannot be revealed as a Stories carousel', async ({ page }) => {
  await setup(page, 'channel')
  await entry(page).click()
  await expect(story(page).getByText('Stories unavailable.')).toBeVisible()
  await expect(page.getByTitle('Stories viewer')).toHaveCount(0)
  expect(await played(page)).toBe(1)
})

for (const mode of ['legacy', 'transition']) {
  test('opens once when the frame address is ' + (mode === 'legacy' ? 'unsupported by the extension' : 'between documents'), async ({ page }) => {
    await setup(page, mode)
    await entry(page).click()
    const host = story(page).locator('.story-document[data-ready]')
    if (mode === 'transition') {
      await expect.poll(() => page.evaluate(() => Reflect.get(window, 'waitingForStoryUrl'))).toBe(true)
      await expect(host).toHaveCount(0)
      await page.evaluate(() => Reflect.get(window, 'finishStoryNavigation')())
    }
    await expect(host).toBeVisible({ timeout: 3000 })
    await expect(page.frameLocator('iframe[title="Stories viewer"]').getByText('Painting day')).toBeVisible()
    await button(page, 'Close stories').click()
    expect(await played(page)).toBe(1)
  })
}

for (const [mode, message] of [['empty', 'No stories right now.'], ['signed-out', 'Sign in to see stories.'], ['denied', 'Permission declined.'],
  ['unread', 'Permission declined.'], ['wrong', 'Stories unavailable.'], ['ambiguous', 'Stories unavailable.'], ['blocked', 'Stories unavailable.']] as const) {
  test('the ' + mode + ' state cannot expose the underlying page or start a story', async ({ page }) => {
    await setup(page, mode)
    await entry(page).click()
    await expect(story(page).getByText(message)).toBeVisible()
    await expect(page.getByTitle('Stories viewer')).toHaveCount(0)
    expect(await played(page)).toBe(0)
    await page.keyboard.press('Escape')
    await expect(story(page)).toHaveCount(0)
  })
}

test('closing a pending permission request prevents a late open and a phone can use the account menu', async ({ page }) => {
  await setup(page, 'pending')
  await page.setViewportSize({ width: 390, height: 844 })
  await button(page, 'User menu').click()
  await button(page, 'Open stories').click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'allowStory'))).toBe(true)
  await button(page, 'Close stories').click()
  await page.evaluate(() => Reflect.get(window, 'allowStory')())
  await expect(story(page)).toHaveCount(0)
  expect(await played(page)).toBe(0)
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
})

test('Stories wait as long as the viewer thinks about the question', async ({ page }) => {
  await movableClock(page)
  await setup(page, 'pending')
  await entry(page).click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'allowStory'))).toBe(true)
  await page.clock.fastForward(600_000)
  await page.evaluate(() => Reflect.get(window, 'allowStory')())
  await expect(page.frameLocator('iframe[title="Stories viewer"]').getByText('Painting day')).toBeVisible()
})

test('Stories that do not open within a minute can be tried again', async ({ page }) => {
  await movableClock(page)
  await setup(page, 'stuck')
  await entry(page).click()
  await expect(page.getByTitle('Stories viewer')).toHaveCount(1)
  await page.clock.fastForward(60_000)
  await expect(story(page).getByRole('button', { name: 'Retry' })).toBeVisible()
  await expect(page.getByTitle('Stories viewer')).toHaveCount(0)
})

test('a guest does not load stories or a connected account page', async ({ page }) => {
  await serve(page)
  await page.goto('/#/live/studio')
  await button(page, 'User menu').click()
  await expect(button(page, 'Open stories')).toHaveCount(0)
  await expect(page.getByTitle('Stories viewer')).toHaveCount(0)
  expect(await played(page)).toBe(0)
})

for (const mode of ['item', 'timeout', 'covered', 'between-items']) {
  test('a visible Story survives ' + mode + ' without an extra click or a second viewer', async ({ page }) => {
    await setup(page, mode)
    await entry(page).click()
    const host = story(page).locator('.story-document[data-ready]')
    await expect(host).toBeVisible({ timeout: 2400 })
    const iframe = page.locator('iframe[title="Stories viewer"]')
    const handle = await iframe.elementHandle()
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'storyChecks') ?? 0)).toBeGreaterThanOrEqual(4)
    await expect(host).toBeVisible()
    expect(await handle!.evaluate(el => el.isConnected)).toBe(true)
    const viewer = page.frameLocator('iframe[title="Stories viewer"]')
    await viewer.getByRole('button', { name: 'Next story' }).click()
    await expect(viewer.getByText('Lake study')).toBeVisible()
    expect(await played(page)).toBe(1)
    await button(page, 'Close stories').click()
    await expect(story(page)).toHaveCount(0)
    await expect(entry(page)).toBeFocused()
  })
}
for (const mode of ['leave', 'external']) {
  test('an open Story that navigates away closes without offering to reopen the page for ' + mode, async ({ page }) => {
    await setup(page, mode)
    const video = (await page.locator('video.main-video').elementHandle())!
    await entry(page).click()
    await expect(story(page).locator('.story-document[data-ready]')).toBeVisible()
    await expect(story(page)).toHaveCount(0, { timeout: 3200 })
    await expect(page.getByTitle('Stories viewer')).toHaveCount(0)
    expect(await played(page)).toBe(1)
    expect(await video.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  })
}
