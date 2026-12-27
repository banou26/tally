import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { sameStart, serve } from './fixture'
import { expectTallyLink } from './share'

const cdn = 'https://static-cdn.jtvnw.net/'
const video = {
  id: '321', title: 'Evening sketch', lengthSeconds: 320, resourceRestriction: null, previewThumbnailURL: cdn + 'art.jpg',
  viewCount: 1200, publishedAt: '2026-01-01T12:00:00Z', game: { displayName: 'Art', slug: 'art' },
}
const clip = { slug: 'LakeView', title: 'A moment at sunset', durationSeconds: 32, thumbnailURL: cdn + 'lake.jpg', viewCount: 1 }
const rows = (nodes: unknown[]) => ({ edges: nodes.map(node => ({ node })) })

const open = async (page: Page, list: (name: string) => unknown) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'channelPage', true)
  })
  const calls: string[] = []
  await page.route(cdn + '**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"/>',
  }))
  await page.route('https://gql.twitch.tv/gql', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = JSON.parse(request.postData()!)
    const name = /query (TallyBroadcasts|TallyClips)\b/.exec(query)?.[1]
    if (!name) return route.fulfill({ headers, json: { data: {} } })
    calls.push(name)
    expect(request.headers().cookie).toBeUndefined()
    expect(request.headers().authorization).toBeUndefined()
    expect(variables).toEqual({ login: 'twitchdev' })
    if (name === 'TallyBroadcasts') expect(query).toContain('resourceRestriction')
    const user = { login: 'twitchdev', ...await list(name) as object }
    return route.fulfill({ headers, json: { data: { user } } })
  })
  await page.goto('/#/live/twitchdev')
  await expect(page.locator('.edge')).toBeVisible()
  return { calls, shelf: page.locator('.library') }
}

test('recording card chapters open the selected timestamp without per-card metadata or autoplay requests', async ({ page }) => {
  const moments = rows([
    { description: 'Travel', positionMilliseconds: 12000, details: { game: { boxArtURL: 'https://other.test/art.png' } } },
    { positionMilliseconds: 0, details: { game: { displayName: 'Art', slug: 'art', boxArtURL: cdn + 'game-54x72.png' } } },
    { description: 'Duplicate', positionMilliseconds: 12000 },
    { description: 'Outside', positionMilliseconds: 320000 },
  ])
  const { calls, shelf } = await open(page, () => ({
    videos: rows([{ ...video, moments }, { ...video, id: '324', moments: rows([]) }]),
  }))
  await shelf.getByRole('button', { name: 'Recent broadcasts' }).click()
  const button = shelf.getByRole('button', { name: 'Chapters for Evening sketch' })
  await expect(button).toHaveCount(1)
  await expect(button).toContainText('2')
  const dialog = shelf.getByRole('group', { name: 'Chapters for Evening sketch' })
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 790 })
    await button.click()
    await expect(dialog).toBeInViewport({ ratio: .99 })
    const choices = dialog.getByRole('link')
    await expect(choices).toHaveCount(2)
    await expect(choices.first()).toContainText('Art')
    const cover = choices.first().locator('img')
    await expect(cover).toHaveAttribute('src', cdn + 'game-54x72.png')
    await expect(cover).toHaveAttribute('referrerpolicy', 'no-referrer')
    await expect(cover).toBeInViewport({ ratio: 1 })
    await expect(choices.last().locator('img')).toHaveCount(0)
    await expect(choices.first()).toHaveAttribute('href', '#/video/321')
    await expect(choices.last()).toContainText('Travel')
    await expect(choices.last()).toHaveAttribute('href', '#/video/321?t=12s')
    await page.keyboard.press('Escape')
    await expect(button).toBeFocused()
  }
  expect(calls).toEqual(['TallyBroadcasts'])
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
  await button.click()
  await dialog.getByRole('link', { name: /Travel/ }).click()
  await expect(page).toHaveURL(/#\/video\/321\?t=12s$/)
  await expect.poll(() => page.locator('video.main-video')
    .evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(11.9)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expectTallyLink(page, 'video/321?t=12s')
})

test('guest shelves open on demand, keep the player mounted and list subscriber-only archives', async ({ page }) => {
  const subOnly = { ...video, id: '123', title: 'Members', resourceRestriction: { type: 'SUB_ONLY' } }
  const blocked = { ...video, id: '124', title: 'Blocked', resourceRestriction: { type: 'GEO_BLOCKED' } }
  const { calls, shelf } = await open(page, name => name === 'TallyBroadcasts' ? { videos: rows([video, subOnly, blocked]) } : { clips: rows([clip]) })
  const same = await sameStart(page)
  const chat = await page.getByRole('log').elementHandle()
  expect(calls).toEqual([])
  await shelf.getByRole('button', { name: 'Recent broadcasts' }).click()
  await expect(shelf.locator('.tile')).toHaveCount(2)
  await expect(shelf.locator('.tile').nth(0)).toHaveAttribute('href', '#/video/321')
  await expect(shelf.locator('.tile').nth(1)).toHaveAttribute('href', '#/video/123')
  await expect(shelf).toContainText('5:20')
  await expect(shelf).toContainText('1.2K views')
  await expect(shelf).toContainText('Members')
  await expect(shelf).not.toContainText('Blocked')
  expect(await same()).toBe(true)
  await shelf.getByText('Watch with live chat').first().click()
  await expect(page.getByText('Return to live')).toBeVisible()
  await page.getByText('Last 30 seconds').click()
  await expectTallyLink(page, 'video/321?t=290s')
  expect(await chat?.evaluate(v => v.isConnected)).toBe(true)
  await page.getByText('Return to live').click()
  await shelf.getByRole('button', { name: 'Clips', exact: true }).click()
  await expect(shelf.locator('.tile')).toHaveAttribute('href', '#/clip/LakeView')
  await shelf.getByRole('button', { name: 'Save for later' }).click()
  await expect(shelf.getByRole('button', { name: 'Remove bookmark' })).toBeVisible()
  await expect(page).toHaveURL(/#\/live\/twitchdev$/)
  await expect(shelf).toContainText('1 view')
  expect(calls).toEqual(['TallyBroadcasts', 'TallyClips'])
  await shelf.getByText('A moment at sunset').click()
  await expect(page).toHaveURL(/#\/clip\/LakeView$/)
  await expect(page.locator('.channel-info')).toContainText('A moment at sunset')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
})

test('the calendar skips empty months and keeps undated broadcasts reachable with live chat actions', async ({ page }) => {
  const leap = await page.evaluate(() => new Date(2024, 1, 29, 12).toISOString())
  const { calls, shelf } = await open(page, () => ({ videos: rows([
    { ...video, publishedAt: '2026-12-25T12:00:00Z' },
    { ...video, id: '412', title: 'Leap day', publishedAt: leap },
    { ...video, id: '413', title: 'No date', publishedAt: null },
  ]) }))
  const original = (await page.locator('video.main-video').elementHandle())!
  await shelf.getByRole('button', { name: 'Recent broadcasts' }).click()
  await shelf.getByRole('button', { name: 'Calendar view' }).click()
  const results = shelf.locator('.calendar-results')
  await expect(results).toContainText('Evening sketch')
  const previous = shelf.getByRole('button', { name: /^Previous month/ })
  const next = shelf.getByRole('button', { name: /^Next month/ })
  await expect(next).toBeDisabled()
  await previous.click()
  await expect(previous).toBeDisabled()
  await expect(results).toContainText('Leap day')
  await expect(shelf.locator('button[data-date]')).toHaveCount(29)
  await expect(results.getByRole('button', { name: 'Watch with live chat' })).toBeVisible()
  await next.click()
  await shelf.getByRole('button', { name: /Date unavailable/ }).click()
  await expect(results).toContainText('No date')
  await shelf.getByLabel('Search recordings').fill('leap')
  await expect(results).toContainText('Leap day')
  await expect(shelf.getByRole('button', { name: /Date unavailable/ })).toHaveCount(0)
  expect(calls).toEqual(['TallyBroadcasts'])
  expect(await original.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
})

test.describe('calendar in a zone that skipped December 30, 2011', () => {
  test.use({ timezoneId: 'Pacific/Apia', locale: 'en-US' })
  test('one button per date, with only the local recording day enabled', async ({ page }) => {
    const { shelf } = await open(page, () => ({ videos: rows([{ ...video, publishedAt: '2011-12-30T11:00:00Z' }]) }))
    await shelf.getByRole('button', { name: 'Recent broadcasts' }).click()
    await shelf.getByRole('button', { name: 'Calendar view' }).click()
    await expect(shelf.locator('button[data-date="2011-12-30"]')).toBeDisabled()
    const day = shelf.locator('button[data-date="2011-12-31"]')
    await expect(day).toHaveAccessibleName(/Saturday, December 31, 2011, 1 recording/)
    await expect(day).toHaveAttribute('aria-pressed', 'true')
  })
})

test('the channel broadcast list groups by day and keeps its live chat actions and active player', async ({ page }) => {
  const { calls, shelf } = await open(page, () => ({ videos: rows([video,
    { ...video, id: '412', title: 'Rainy night', publishedAt: '2026-02-15T08:00:00Z' },
    { ...video, id: '413', title: 'Unknown', publishedAt: null }]) }))
  const original = (await page.locator('video.main-video').elementHandle())!
  const same = await sameStart(page)
  await shelf.getByRole('button', { name: 'Recent broadcasts' }).click()
  await shelf.getByRole('button', { name: 'Timeline view' }).click()
  const groups = shelf.locator('[data-day]')
  await expect(groups).toHaveCount(3)
  await expect(groups.first()).toContainText('Rainy night')
  await expect(groups.last()).toContainText('Date unavailable')
  await shelf.getByLabel('Sort recordings').selectOption('oldest')
  await expect(groups.first()).toContainText('Evening sketch')
  await shelf.getByLabel('Search recordings').fill('Rain')
  await expect(groups).toHaveCount(1)
  expect(calls).toEqual(['TallyBroadcasts'])
  expect(await original.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  expect(await same()).toBe(true)
  await groups.getByRole('button', { name: 'Watch with live chat' }).click()
  await expect(page.getByText('Return to live')).toBeVisible()
})

test('a guest library distinguishes missing data from an empty list and retries in place', async ({ page }) => {
  let count = 0
  const { shelf } = await open(page, () => ({ clips: count++ ? rows([]) : null }))
  const player = await page.locator('.main-video').elementHandle()
  await shelf.getByRole('button', { name: 'Clips' }).click()
  await expect(shelf).not.toContainText('No clips.')
  await shelf.getByRole('button', { name: 'Retry' }).click()
  await expect(shelf).toContainText('No clips.')
  expect(await player?.evaluate(v => v.isConnected)).toBe(true)
})

test('switching guest shelves ignores a late response and small screens keep cards inside the channel', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 670 })
  const delayed = Promise.withResolvers<object>()
  const { calls, shelf } = await open(page, name => name === 'TallyBroadcasts' ? delayed.promise : { clips: rows([clip]) })
  try {
    await shelf.scrollIntoViewIfNeeded()
    await expect(shelf).toBeInViewport({ ratio: 1 })
    await shelf.getByRole('button', { name: 'Recent broadcasts' }).click()
    await expect.poll(() => calls).toEqual(['TallyBroadcasts'])
    const loading = shelf.getByRole('status', { name: 'Loading videos' })
    await expect(loading.locator('.loading-cover').first()).toBeVisible()
    await expect(loading.locator('a, button, img, video')).toHaveCount(0)
    expect(await shelf.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await shelf.getByRole('button', { name: 'Clips' }).click()
    await expect(shelf).toContainText('A moment at sunset')
  } finally { delayed.resolve({ videos: rows([video]) }) }
  expect(await shelf.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(shelf.locator('.tile')).toHaveAttribute('href', '#/clip/LakeView')
  await shelf.getByRole('button', { name: 'Clips' }).click()
  await expect(shelf.locator('.tile')).toHaveCount(0)
  expect(calls).toEqual(['TallyBroadcasts', 'TallyClips'])
})
