import { expect, test, type Page } from '@playwright/test'
import { choose, lateStart, sameStart, saved, serve, slowEnd, stored } from './fixture'
import { image, pages, side } from '../fixtures/following'

const creator = 'studio'
// Keep the browser and the mocked broadcast in the same local week, even on Sunday nights.
const scheduleNow = Date.parse('2026-12-23T12:00:00Z')
const reminderDelay = 2 * 60 * 60_000
const owner = { login: creator, displayName: 'Studio', profileImageURL: image('studio'), roles: { isPartner: true } }
const still = 'https://static-cdn.jtvnw.net/painting.jpg'
const game = { name: 'Art', displayName: 'Art', slug: 'art' }
const recording = {
  id: '401', title: 'Light in the valley', previewThumbnailURL: still, lengthSeconds: 20, owner,
  game, resourceRestriction: null, viewCount: 1270, publishedAt: '2026-03-01T17:01:00Z',
  moments: { edges: [{ node: { description: 'Mixing colors', positionMilliseconds: 0 } },
    { node: { description: 'Painting the cabin', positionMilliseconds: 8000 } }] },
}
const clip = { title: 'One last detail', thumbnailURL: still, durationSeconds: 18, slug: 'LastBird', viewCount: 320, game }
const player = (page: Page) => page.locator('video.main-video')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true })
const open = async (page: Page, path = '#/live/studio', connected = false) => {
  await serve(page, 'dist')
  await slowEnd(page)
  await page.addInitScript(({ connected, pages, side }) => {
    if (connected) sessionStorage.setItem('tally.reconnect', '1')
    Object.assign(window, { fixtureReturning: connected, fixturePages: pages, fixtureRail: side, fixtureFollows: { studio: 'off' },
      catalogPage: true, mediaPage: true, channelPage: true, liveQualities: true })
  }, { connected, pages, side })
  await page.route('https://static-cdn.jtvnw.net/**', r => r.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#3d3d63"/></svg>',
  }))
  const calls: string[] = []
  await page.route('https://gql.twitch.tv/gql', r => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID,Content-Type' }
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const { query } = r.request().postDataJSON()
    const operation = /query (\w+)/.exec(query)?.[1]
    calls.push(operation ?? '')
    const user = { ...owner, description: 'A studio by the water.',
      stream: { type: 'live', title: 'Last light at Pine Lake', viewersCount: 4362, game,
        createdAt: '2026-01-01T12:00:00Z', freeformTags: [{ name: 'Watercolor' }] } }
    const data = operation === 'TallyChannel' ? { user } :
      operation === 'TallySchedule' ? { user: { ...owner, channel: { schedule: { segments: [
        { title: 'Night skies', startAt: new Date(scheduleNow + reminderDelay).toISOString() },
      ] } } } } :
        operation === 'TallyVideo' ? { video: recording } :
          operation === 'TallyClip' ? { clip: { ...clip, broadcaster: owner } } :
            operation === 'TallyBroadcasts' ? { user: { ...owner, videos: { edges: [{ node: recording }] } } } :
              operation === 'TallyClips' ? { user: { ...owner, clips: { edges: [{ node: clip }] } } } : {}
    return r.fulfill({ headers, json: { data } })
  })
  await page.goto('/' + path)
  return calls
}

test('theater places channel information in unused vertical space without shrinking the picture', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 840 })
  await open(page)
  const video = player(page)
  await expect(video).toHaveJSProperty('paused', false)
  const original = await video.elementHandle()
  await page.keyboard.press('Alt+t')
  const info = page.locator('.toolbar .identity')
  await expect(info).toBeInViewport({ ratio: 1, timeout: 1400 })
  await expect(info.locator('.viewers')).toContainText('4.4K')
  await expect(info.locator('time')).toBeVisible()
  await expect(info).toContainText('Last light at Pine Lake')
  await expect(info).toContainText('Watercolor')
  await expect(info.getByRole('link', { name: 'Art', exact: true })).toBeVisible()
  const measure = () => video.evaluate((v: HTMLVideoElement) => {
    const frame = v.getBoundingClientRect()
    const info = document.querySelector('.toolbar')!.getBoundingClientRect()
    const actual = frame.width * v.videoHeight / v.videoWidth
    return { fits: frame.height >= actual - 1, gap: Math.round(info.top - frame.bottom), bottom: info.bottom <= innerHeight + 1 }
  })
  await expect.poll(measure).toEqual({ fits: true, gap: 2, bottom: true })
  await page.setViewportSize({ width: 1920, height: 680 })
  await expect(info).not.toBeInViewport()
  await expect.poll(async () => (await video.boundingBox())!.height).toBeCloseTo(678, 0)
  await page.setViewportSize({ width: 1280, height: 1030 })
  await expect.poll(measure).toEqual({ fits: true, gap: 2, bottom: true })
  await page.keyboard.press('Escape')
  await expect(page.locator('.topbar')).toBeVisible()
  expect(await original?.evaluate(el => el.isConnected)).toBe(true)
})

test('hovering a past broadcast below live playback preserves the main video, sound and draft', async ({ page }) => {
  await open(page)
  const main = player(page)
  await expect(main).toHaveJSProperty('paused', false)
  const original = (await main.elementHandle())!
  const draft = page.getByLabel('Chat draft')
  await draft.fill('Keep this in live chat')
  const sound = () => main.evaluate((v: HTMLVideoElement) => [v.volume, v.muted])
  const before = await sound()
  await button(page, 'Recent broadcasts').click()
  const tile = page.locator('.library-card .tile').first()
  await tile.hover()
  const movie = tile.locator('video')
  await expect(movie).toHaveAttribute('data-playing', 'true')
  await expect(movie).toHaveJSProperty('muted', true)
  const soundButton = page.locator('.library-card').getByRole('button', { name: 'Unmute card previews' }).first()
  await soundButton.click()
  await expect(movie).toHaveJSProperty('muted', false)
  await expect(main).toHaveJSProperty('paused', false)
  expect(await sound()).toEqual(before)
  await expect(draft).toHaveValue('Keep this in live chat')
  await main.hover()
  await expect(movie).toHaveCount(0)
  expect(await original.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['studio', '401'])
})

test('channel Videos always shows the calendar and timed list without changing Watch later or clips', async ({ page }) => {
  await choose(page, { feed: { creatorVideosView: 'timeline' } })
  const calls = await open(page, '#/channel/studio/videos')
  const main = page.locator('main')
  const localDay = await page.evaluate(iso => {
    const published = new Date(iso)
    return new Date(published.getTime() - published.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
  }, recording.publishedAt)
  const day = main.locator('[data-day="' + localDay + '"]')
  const title = main.locator('.media-title')
  await expect(title).toHaveText('Light in the valley')
  await expect(page.getByRole('region', { name: 'Recording calendar' })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Recording view' })).toHaveCount(0)
  await expect(day.locator('.broadcast-time')).toBeVisible()
  await expect(day.locator('.tile')).toHaveAttribute('href', '#/video/401')
  await expect(main.getByLabel('Sort videos')).toHaveCount(0)
  await main.getByLabel('Search recordings').fill('Art valley')
  await expect(day).toBeVisible()
  await button(page, 'Date range').click()
  await main.getByLabel('To', { exact: true }).fill('2026-02-28')
  await expect(main.getByText('No matching recordings.')).toBeVisible()
  await button(page, 'Clear filters').click()
  await expect(day).toBeVisible()
  await day.getByRole('button', { name: 'Save for later' }).click()
  expect(calls.filter(name => name === 'TallyBroadcasts')).toHaveLength(1)
  await main.getByLabel('Video type').selectOption('HIGHLIGHT')
  await expect.poll(() => calls.filter(name => name === 'TallyBroadcasts').length).toBe(2)
  await expect(day).toBeVisible()
  await main.getByRole('link', { name: 'Clips', exact: true }).click()
  await expect(title).toHaveText('One last detail')
  await expect(button(page, 'Timeline view')).toHaveCount(0)
  await page.evaluate(() => { location.hash = '#/library/later' })
  await expect(button(page, 'Grid view')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Calendar view').click()
  await expect(day.locator('.media-title')).toHaveText('Light in the valley')
  await expect(player(page)).toHaveCount(0)
  await page.evaluate(() => { location.hash = '#/channel/studio/videos' })
  await expect(page.getByRole('region', { name: 'Recording calendar' })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Recording view' })).toHaveCount(0)
  const top = button(page, 'Most viewed')
  await top.click()
  await expect(top).toHaveAttribute('aria-pressed', 'true')
  await top.click()
  await expect(day).toBeVisible()
  await expect(top).toHaveAttribute('aria-pressed', 'false')
  await page.evaluate(() => { location.hash = '#/library/later' })
  await expect(button(page, 'Calendar view')).toHaveAttribute('aria-pressed', 'true')
  await expect(day.locator('.media-title')).toHaveText('Light in the valley')
})

test('a creator recording preview respects reduced motion and the browsing preference, and skips clips', async ({ page }) => {
  await page.clock.install()
  await open(page, '#/channel/studio')
  const recording = page.locator('.creator-shelf .tile[href="#/video/401"]')
  await expect(recording).toBeVisible()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await recording.hover()
  await page.clock.fastForward(900)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.locator('.creator-shelf .tile[href="#/clip/LastBird"]').hover()
  await page.clock.fastForward(900)
  await button(page, 'Settings').click()
  await page.getByRole('switch', { name: 'Play previews while browsing' }).click()
  await page.keyboard.press('Escape')
  await recording.hover()
  await page.clock.fastForward(900)
  await expect(page.locator('video')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups') ?? [])).toEqual([])
})

test('creator tabs group public media, schedule reminders, profile and account actions without autoplay', async ({ page }) => {
  await page.clock.setFixedTime(scheduleNow)
  const calls = await open(page, '#/channel/studio')
  const profile = page.getByRole('navigation', { name: 'Channel sections' })
  await expect(page.getByRole('heading', { name: /Studio/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Watch live' })).toBeVisible()
  await expect(page.locator('.creator-shelf .media-title')).toHaveText(['Light in the valley', 'One last detail'])
  await expect(player(page)).toHaveCount(0)
  await profile.getByText('Schedule').click()
  await expect(page.getByText('Night skies')).toBeVisible()
  await button(page, 'Remind me').click()
  await button(page, 'My notifications').click()
  const notices = page.getByRole('dialog', { name: 'Notifications' })
  await expect(notices).toContainText('Night skies')
  await notices.getByRole('button', { name: 'Remove' }).click()
  await expect(notices).toContainText('No new alerts')
  await page.keyboard.press('Escape')
  await profile.getByText('About').click()
  await expect(page.locator('.creator-summary')).toContainText('A studio by the water')
  await profile.getByText('Videos').click()
  await expect(page.getByLabel('Video type')).toBeVisible()
  await button(page, 'Most viewed').click()
  await button(page, 'Save for later').click()
  await profile.getByText('Clips').click()
  await expect(page.getByLabel('Clip period')).toBeVisible()
  await button(page, 'Save for later').click()
  await expect(player(page)).toHaveCount(0)
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  const library = page.getByRole('navigation', { name: 'Library sections' })
  await library.getByText('Clips').click()
  await expect(page.locator('main .media-title')).toHaveText('One last detail')
  await expect(page.locator('main .tile')).toHaveAttribute('href', '#/clip/LastBird')
  await button(page, 'Remove bookmark').click()
  await expect(page.getByText('No saved clips')).toBeVisible()
  await library.getByText('Watch later').click()
  await expect(page.locator('main .media-title')).toHaveText('Light in the valley')
  expect(calls).toEqual(expect.arrayContaining(['TallySchedule', 'TallyClips', 'TallyBroadcasts']))
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('main .media-title')).toHaveText('Light in the valley')
})

test('chapter arrows work on opening before the next animation frame and keep the new focus', async ({ page }) => {
  const start = new Date('2026-03-01T12:00:00Z')
  await page.clock.install({ time: start })
  await open(page, '#/video/401')
  await expect(player(page)).toHaveJSProperty('paused', false)
  await button(page, 'Pause').click()
  await page.clock.pauseAt(start.getTime() + 30_000)
  await button(page, 'Chapters').dispatchEvent('click')
  const menu = page.getByRole('dialog', { name: 'Chapters' })
  await expect(menu.getByRole('button', { name: /Mixing colors/ })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.clock.runFor(40)
  await expect(menu.getByRole('button', { name: /Painting the cabin/ })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Chapters')).toHaveAccessibleDescription('Painting the cabin')
  await button(page, 'Chapters').dispatchEvent('click')
  await expect(menu.getByRole('button', { name: /Painting the cabin/ })).toBeFocused()
})

test('recording chapter selection, hover labels and bar divisions follow the same paused video', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 820 })
  await open(page, '#/video/401')
  const movie = player(page)
  await expect(movie).toHaveJSProperty('paused', false)
  await button(page, 'Pause').click()
  const original = (await movie.elementHandle())!
  const control = button(page, 'Chapters')
  await expect(control).toHaveAccessibleDescription('Mixing colors')
  const rail = page.locator('.seek-track')
  const split = rail.locator('.chapter-break')
  await expect(split).toHaveCount(1)
  const bar = (await rail.boundingBox())!
  const gap = (await split.boundingBox())!
  const length = await movie.evaluate((v: HTMLVideoElement) => v.duration)
  expect(Math.abs(gap.x + gap.width / 2 - bar.x - bar.width * 8 / length)).toBeLessThan(1)
  expect(gap.width).toBeGreaterThanOrEqual(2)
  await expect(rail.locator('i')).toHaveCount(0)
  await page.mouse.move(bar.x + bar.width * .75, bar.y + 1)
  await expect(page.locator('.hover-time')).toContainText('Painting the cabin')
  await control.click()
  const menu = page.getByRole('dialog', { name: 'Chapters' })
  await expect(menu.getByRole('button', { name: /Mixing colors/ })).toHaveAttribute('aria-current', 'true')
  await expect(menu.getByRole('button', { name: /Painting the cabin/ })).toContainText('0:08')
  await menu.getByRole('button', { name: /Mixing colors/ }).press('ArrowDown')
  await expect(menu.getByRole('button', { name: /Painting the cabin/ })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(menu).toHaveCount(0)
  await expect(control).toBeFocused()
  await expect(control).toHaveAccessibleDescription('Painting the cabin')
  await expect.poll(() => movie.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(8, 1)
  await expect(movie).toHaveJSProperty('paused', true)
  expect(await original.evaluate(el => el.isConnected)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['401'])
  await page.locator('.player').focus()
  await page.mouse.move(0, 0)
  await expect(page.locator('.idle-progress .chapter-break')).toBeVisible({ timeout: 5500 })
})

test('chapters remain reachable at phone widths, in fullscreen and with chat hidden', async ({ page }) => {
  await open(page, '#/video/401')
  await expect(player(page)).toHaveJSProperty('paused', false)
  await button(page, 'Hide chat').click()
  for (const width of [740, 580, 390, 320, 280]) {
    await page.setViewportSize({ width, height: 780 })
    await player(page).hover()
    await expect(button(page, 'Chapters')).toBeInViewport({ ratio: 1 })
    expect(await page.locator('.control-row').evaluate(row => row.scrollWidth <= row.clientWidth)).toBe(true)
  }
  const full = await page.evaluate(() => document.fullscreenEnabled)
  if (full) await button(page, 'Fullscreen').click()
  await button(page, 'Chapters').click()
  const menu = page.getByRole('dialog', { name: 'Chapters' })
  const select = menu.getByRole('button', { name: /Painting the cabin/ })
  await expect(select).toBeInViewport({ ratio: 1 })
  await select.click()
  await expect.poll(() => player(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(7.95)
  await expect(player(page)).toHaveJSProperty('paused', false)
  if (full) await expect(page.locator('.player:fullscreen')).toBeVisible()
})

test('a chapter chosen before the recording has loaded still plays from there', async ({ page }) => {
  await lateStart(page)
  await open(page, '#/video/401')
  await tab(page, 'Moments').click()
  await page.getByRole('button', { name: /Painting the cabin/ }).click()
  await expect.poll(() => player(page).evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThanOrEqual(7.95)
})

for (const [what, name] of [['a chapter', /Painting the cabin/], ['a saved selection', /^The brightest star/]] as const) {
  test(what + ' chosen before the recording has loaded does not count for the next one', async ({ page }) => {
    await lateStart(page, 60)
    await saved(page, { 'moment/video/401/1': { at: 5, value: {
      label: 'The brightest star', time: 9, end: 12, entry: { title: 'Light in the valley', thumbnail: '', name: 'Studio', channel: 'studio' },
    } } })
    await open(page, '#/video/401')
    await tab(page, 'Moments').click()
    await page.getByRole('button', { name }).click()
    await player(page).evaluate((video: HTMLVideoElement) => {
      video.addEventListener('playing', () => Reflect.set(window, 'began', video.currentTime), { once: true })
      location.hash = '#/video/402'
    })
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'began'))).toBeLessThan(1)
    expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['401', '402'])
  })
}

test('a chapter seeks without a second decoder and a named bookmark reopens from Library', async ({ page }) => {
  await open(page, '#/video/401')
  await expect(player(page)).toHaveJSProperty('paused', false)
  const same = await sameStart(page)
  await button(page, 'Pause').click()
  await tab(page, 'Moments').click()
  await page.getByRole('button', { name: /Painting the cabin/ }).click()
  await expect.poll(() => player(page).evaluate((video: HTMLVideoElement) => video.currentTime)).toBeCloseTo(8, 1)
  await button(page, 'Save').click()
  const editor = page.getByRole('dialog', { name: 'Save a moment' })
  await editor.getByLabel('Moment name').fill('Bring out the stars')
  await editor.getByRole('button', { name: 'Save moment' }).click()
  await expect(page.locator('.saved-moments')).toContainText('Bring out the stars')
  await tab(page, 'Replay').click()
  expect(await same()).toBe(true)
  await button(page, 'Play').click()
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  await expect(page.getByRole('complementary', { name: 'Mini player' })).toBeVisible()
  await expect(page.locator('main .media-title')).toHaveText('Light in the valley')
  const card = page.locator('main .media-card')
  await card.getByRole('button', { name: 'Options for Light in the valley' }).click()
  await button(page, 'Remove from Continue watching').click()
  await expect(page.getByText('No unfinished recordings')).toBeVisible()
  const library = page.getByRole('navigation', { name: 'Library sections' })
  await library.getByText('History').click()
  await expect(page.locator('main .media-title')).toHaveText('Light in the valley')
  await library.getByText('Moments').click()
  await page.getByRole('button', { name: /^Bring out the stars/ }).click()
  await expect(page).toHaveURL(/#\/video\/401\?t=8s$/)
  await expect.poll(() => player(page).evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThanOrEqual(7.95)
  expect(await same()).toBe(true)
  await expect(player(page)).toHaveCount(1)
  expect(JSON.stringify(await stored(page))).not.toContain('Bring out the stars')
})

test('a signed-in watch can open channel details and settings, browse with a dock and return on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, '#/live/studio', true)
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  const original = (await player(page).elementHandle())!
  const draft = page.getByLabel('Message', { exact: true })
  await draft.fill('still drawing')
  await tab(page, 'Channel').click()
  await expect(page.locator('.room-profile')).toContainText('A studio by the water')
  await tab(page, 'Chat').click()
  await expect(draft).toHaveValue('still drawing')
  for (const [width, height] of [[390, 844], [320, 580], [375, 667], [430, 932], [768, 1024]] as const) {
    await page.setViewportSize({ width, height })
    await player(page).hover()
    await expect(page.locator('.controls')).toHaveCSS('opacity', '1')
    await expect(button(page, 'Chat')).toBeInViewport({ ratio: 1 })
    await expect(button(page, 'Chat settings')).toBeInViewport({ ratio: 1 })
    const layout = await page.evaluate(() => {
      const composer = document.querySelector('.chat [aria-label="Chat settings"]')!.getBoundingClientRect()
      const nav = document.querySelector('.phone-nav')!.getBoundingClientRect()
      const chat = document.querySelector('.watch .chat')!.getBoundingClientRect()
      const controls = document.querySelector('.control-row')!.getBoundingClientRect()
      const picture = document.querySelector('video.main-video')!.getBoundingClientRect()
      return {
        overlay: controls.top >= picture.top && controls.bottom <= picture.bottom && chat.top >= picture.bottom - .5,
        reachable: composer.bottom <= (nav.height ? nav.top : innerHeight) + .5,
        fits: document.documentElement.scrollWidth <= innerWidth,
      }
    })
    expect(layout, width + 'x' + height).toEqual({ overlay: true, reachable: true, fits: true })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  const nav = page.getByRole('navigation', { name: 'Tally', exact: true })
  await nav.getByText('Library').click()
  const dock = page.getByRole('complementary', { name: 'Mini player' })
  await expect(dock).toHaveCSS('height', '80px')
  await dock.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect(player(page)).toHaveJSProperty('paused', true)
  await nav.getByText('Watch').click()
  await expect(tab(page, 'Chat')).toBeVisible()
  expect(await original.evaluate(element => element.isConnected)).toBe(true)
  await expect(player(page)).toHaveJSProperty('paused', true)
})

test('settings, keyboard shortcuts and a movable desktop mini player share the current watch', async ({ page }) => {
  await open(page)
  await expect(player(page)).toHaveJSProperty('paused', false)
  const original = (await player(page).elementHandle())!
  const settings = button(page, 'Settings')
  await settings.click()
  const sheet = page.getByRole('dialog', { name: 'Settings' })
  await sheet.getByText('Appearance', { exact: true }).click()
  await sheet.getByRole('switch', { name: 'Light theme' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await sheet.getByRole('switch', { name: 'Reduce motion' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-reduce', '')
  await sheet.getByText('Following', { exact: true }).click()
  await sheet.getByRole('switch', { name: 'Hide viewer counts' }).click()
  await expect(page.locator('.toolbar .viewers')).toHaveCount(0)
  await sheet.getByText('Playback', { exact: true }).click()
  await button(page, 'Keyboard shortcuts').click()
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toContainText('Save this moment')
  await page.keyboard.press('Escape')
  await expect(settings).toBeFocused()
  await page.keyboard.press('t')
  await expect(page.locator('.watch.theater')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('.player').press('i')
  const dock = page.getByRole('complementary', { name: 'Mini player' })
  const before = (await dock.boundingBox())!
  await button(page, 'Move mini player').press('Shift+ArrowLeft')
  expect((await dock.boundingBox())!.x).toBeLessThan(before.x)
  await button(page, 'Return to channel').click()
  expect(await original.evaluate(element => element.isConnected)).toBe(true)
})

test('a saved clip stays after signing out of Twitch', async ({ page }) => {
  await open(page, '#/channel/studio/clips', true)
  await expect(button(page, 'Unfollow')).toBeEnabled()
  await button(page, 'Save for later').click()
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('navigation', { name: 'Library sections' }).getByText('Clips').click()
  await expect(page.getByText('One last detail', { exact: true })).toBeVisible()
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await expect(button(page, 'Sign in')).toBeVisible()
  await expect(page.getByText('One last detail', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'accountChanges') ?? [])).toEqual([])
})

test('the composer stays reachable when the phone keyboard shrinks only the visual viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, '#/live/studio', true)
  const draft = page.getByLabel('Message', { exact: true })
  await draft.fill('Before the keyboard opens')
  const resize = async (height: number) => page.evaluate(height => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { configurable: true, value: height })
    viewport.dispatchEvent(new Event('resize'))
  }, height)
  await resize(482)
  await expect(page.locator('.phone-nav')).toBeHidden()
  await expect.poll(async () => {
    const box = (await button(page, 'Chat').boundingBox())!
    const input = (await draft.boundingBox())!
    return input.y >= 51 && box.y + box.height <= 482
  }).toBe(true)
  await resize(844)
  await expect(draft).toHaveValue('Before the keyboard opens')
  await expect(page.locator('.phone-nav')).toBeVisible()
  await expect(button(page, 'Chat')).toBeInViewport({ ratio: 1 })
})

test('Playback settings use the actual stream levels and reduced motion suspends ambient rendering', async ({ page }) => {
  await open(page)
  await expect(player(page)).toHaveJSProperty('paused', false)
  const image = (await player(page).elementHandle())!
  const sheet = page.getByRole('dialog', { name: 'Settings' })
  await button(page, 'Settings').click()
  await sheet.getByRole('button', { name: /Picture quality/ }).click()
  const quality = page.getByRole('dialog', { name: 'Quality' })
  await expect(quality.getByRole('button', { name: '216p', exact: true })).toBeVisible()
  await expect(quality.getByRole('button', { name: '720p', exact: true })).toHaveCount(0)
  await quality.getByRole('button', { name: 'Auto', exact: true }).click()
  await button(page, 'Settings').click()
  await sheet.getByRole('switch', { name: 'Full-page ambient mode' }).click()
  await expect(page.locator('.ambient-layer[data-lit]')).toHaveCount(1)
  await sheet.getByText('Appearance', { exact: true }).click()
  await sheet.getByRole('switch', { name: 'Reduce motion' }).click()
  await expect(page.locator('.ambient-layer')).toHaveCount(0)
  await sheet.getByRole('switch', { name: 'Reduce motion' }).click()
  await expect(page.locator('.ambient-layer[data-lit]')).toHaveCount(1)
  expect(await image.evaluate(node => node.isConnected)).toBe(true)
})

test('Follow, Subscribe and Notifications have the same visual and keyboard order across channel views', async ({ page, browserName }) => {
  await open(page, '#/live/studio', true)
  const next = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
  const check = async (host: string) => {
    const group = page.locator(host + ' .channel-actions')
    const follow = group.getByRole('button', { name: 'Unfollow', exact: true })
    const subscribe = group.getByRole('button', { name: 'Subscribe', exact: true })
    const bell = group.getByRole('button', { name: /^Notifications/ })
    await expect(follow).toBeEnabled()
    await expect(subscribe).toBeVisible()
    await expect(bell).toBeEnabled()
    const [heart, star, alerts] = await Promise.all([follow.boundingBox(), subscribe.boundingBox(), bell.boundingBox()])
    expect(heart!.x + heart!.width).toBeLessThanOrEqual(star!.x)
    expect(star!.x + star!.width).toBeLessThanOrEqual(alerts!.x)
    expect(alerts!.x + alerts!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    await follow.focus()
    await page.keyboard.press(next)
    await expect(subscribe).toBeFocused()
    await page.keyboard.press(next)
    await expect(bell).toBeFocused()
  }
  await check('.toolbar')
  await page.keyboard.press('Alt+t')
  await button(page, 'Channel details').click()
  await check('.stream-overlay')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await check('.toolbar')
  await page.evaluate(() => { location.hash = '#/channel/studio' })
  await check('.creator-identity')
  await page.setViewportSize({ width: 280, height: 640 })
  await check('.creator-identity')
  const title = page.locator('.creator-identity h1')
  expect(await title.evaluate(el => el.clientHeight)).toBeLessThan(30)
  await page.setViewportSize({ width: 1440, height: 900 })
  await check('.creator-identity')
  expect(await page.evaluate(() => Reflect.get(window, 'accountChanges') ?? [])).toEqual([])
})

test('full-page ambient light shines through channel and chat actions without dimming their contents', async ({ page }) => {
  await open(page, '#/live/studio', true)
  await expect(button(page, 'Unfollow')).toBeEnabled()
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  await page.getByLabel('Message', { exact: true }).fill('Local draft only')
  const controls = page.locator('.toolbar .follow, .toolbar .support-options > button, .chat .compose .primary, .topbar .search-box input, .chat .draft')
  const colors = () => controls.evaluateAll(nodes => nodes.map(node => {
    const style = getComputedStyle(node)
    const ctx = document.createElement('canvas').getContext('2d')!
    const alpha = (color: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      return ctx.getImageData(0, 0, 1, 1).data[3]! / 255
    }
    return { name: node.className, background: alpha(style.backgroundColor), foreground: alpha(style.color), opacity: style.opacity }
  }))
  await expect(controls).toHaveCount(5)
  const normal = await colors()
  expect(normal.some(row => row.background === 1)).toBe(true)
  await button(page, 'Settings').click()
  await page.getByRole('switch', { name: 'Full-page ambient mode' }).click()
  await expect(page.locator('.ambient-layer[data-lit]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.mouse.move(0, 0)
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
    for (const item of await colors()) {
      expect(item.opacity, item.name).toBe('1')
      expect(item.foreground, item.name).toBe(1)
      expect(item.background, item.name).toBeLessThan(.55)
    }
    await button(page, 'Subscribe').hover()
    for (const item of await colors()) expect(item.background, item.name).toBeLessThan(.7)
    await page.mouse.move(0, 0)
  }
  await button(page, 'Subscribe').click()
  const menu = page.locator('.toolbar .support-options .flyout')
  await expect(menu).toBeVisible()
  await expect(menu).toHaveCSS('background-color', 'rgb(32, 32, 38)')
  await page.keyboard.press('Escape')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.locator('.ambient-layer[data-lit]')).toHaveCount(0)
  expect(await colors()).toEqual(normal)
})

test('a reminder becomes unread at the scheduled time and opens the channel', async ({ page }) => {
  await page.clock.install({ time: scheduleNow })
  await open(page, '#/channel/studio/schedule')
  await button(page, 'Remind me').click()
  await expect(button(page, 'Reminder on')).toBeVisible()
  const bell = button(page, 'My notifications')
  await expect(bell).not.toHaveAttribute('data-unread', 'true')
  await bell.click()
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toContainText('Night skies')
  await page.keyboard.press('Escape')
  await expect(bell).not.toHaveAttribute('data-unread', 'true')
  await page.clock.fastForward(reminderDelay + 1000)
  await expect(bell).toHaveAttribute('data-unread', 'true')
  await bell.click()
  await expect(page.getByRole('link', { name: /Night skies/ })).toHaveAttribute('href', '#/live/studio')
})
