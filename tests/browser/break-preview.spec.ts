import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { choose, serve } from './fixture'

const playlist = readFileSync('tests/fixtures/media/tiles.m3u8', 'utf8')
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString()
const live = playlist.replaceAll('2.000000,', '2.000000,live')
  .replace('#EXTINF:', '#EXT-X-PROGRAM-DATE-TIME:' + at(0) + '\n#EXTINF:')
const pod = (start: number, duration: number, broadcast = false) => {
  let offset = -2
  return playlist.replaceAll('2.000000,', value => {
    offset += 2
    return value + (!broadcast && offset >= start && offset < start + duration ? 'commercial' : 'live')
  }).replace('#EXTINF:', '#EXT-X-DATERANGE:ID="break",CLASS="twitch-stitched-ad",START-DATE="' + at(start) +
    '",DURATION=' + duration + '\n#EXT-X-PROGRAM-DATE-TIME:' + at(0) + '\n#EXTINF:')
}

const main = (page: Page) => page.locator('video[aria-label="Video"]')
const companion = (page: Page) => page.locator('.break-preview:not([hidden])')
const swaps = (page: Page) => page.getByRole('button', { name: 'Swap pictures', exact: true })
const requests = (page: Page) => page.evaluate(() => ({
  watch: Reflect.get(window, 'playbackLookups'),
  preview: Reflect.get(window, 'previewLookups') ?? [],
  variants: [...new Set((Reflect.get(window, 'mediaVisits') as { pathname: string }[])
    .map(e => e.pathname).filter(p => p.startsWith('/preview/')))],
}))

const openBreak = async (page: Page, primary = pod(16, 6), response = 'ok') => {
  await serve(page, 'dist')
  await page.route('**/fixture/tiles.m3u8', route => route.fulfill({ body: primary }))
  await page.route('**/fixture/preview.m3u8', route => route.fulfill({ body: response === 'another break' ? pod(0, 24) : live }))
  await page.addInitScript(mode => {
    Object.assign(window, { mediaPage: true, previewCase: mode, liveQualities: true })
  }, response)
  await page.goto('/#/live/twitchdev')
  await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(17)
  await main(page).evaluate((v: HTMLVideoElement) => { v.playbackRate = 0.5 })
}

test('during the playing break a muted live picture fills the player, swaps and gives the same video back', async ({ page }) => {
  await openBreak(page)
  const video = main(page)
  const saved = await video.elementHandle()
  // The main video can still be temporarily muted while this video-only preview loads.
  const sound = () => video.evaluate((v: HTMLVideoElement) => [v.volume, v.muted])
  await page.getByLabel('Volume', { exact: true }).fill('0.5')
  const preview = companion(page)
  const swap = swaps(page)
  await expect(swap).toBeVisible({ timeout: 2900 })
  const dimensions = () => page.locator('.player').evaluate(player => {
    const [main, preview] = Array.from(player.querySelectorAll('video'))
    return [main!.clientWidth, preview?.clientWidth, player.clientWidth]
  })
  const [small, large, width] = await dimensions()
  expect(large).toBe(width)
  expect(small).toBeLessThan(width! * .45)
  await expect(preview).toHaveJSProperty('muted', true)
  expect(await sound()).toEqual([0.5, false])
  const moving = () => page.locator('.player video').evaluateAll((videos: HTMLVideoElement[]) => videos.every(v =>
    v.currentSrc.startsWith('blob:') && v.videoWidth > 0 && !v.paused && v.getVideoPlaybackQuality().totalVideoFrames > 6))
  await expect.poll(moving).toBe(true)
  expect(await requests(page)).toEqual({ watch: ['twitchdev'], preview: ['twitchdev'], variants: ['/preview/medium.m3u8'] })
  await swap.click()
  await expect.poll(dimensions).toEqual([large, small, width])
  await swap.press('Enter')
  await expect.poll(dimensions).toEqual([small, large, width])
  expect(await sound()).toEqual([0.5, false])
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 22.25 })
  // An explicit seek past the break should not wait for the four-second stall timeout.
  await expect(preview).toHaveCount(0, { timeout: 1800 })
  await expect(swap).toHaveCount(0)
  await expect.poll(() => video.evaluate(v => v.clientWidth)).toBe(width)
  expect(await saved?.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  expect((await requests(page)).preview).toEqual(['twitchdev'])
  await expect(page.locator('.player iframe')).toHaveCount(0)
})

test('a smaller rendition works on its own, and hiding the tab releases only the muted decoder', async ({ page }) => {
  await openBreak(page, pod(0, 24), 'low-only')
  await expect(swaps(page)).toBeVisible()
  const preview = await companion(page).elementHandle()
  const primary = await main(page).elementHandle()
  expect((await requests(page)).variants).toEqual(['/preview/low.m3u8'])
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(companion(page)).toHaveCount(0)
  expect(await preview?.evaluate(v => (v as HTMLVideoElement).hidden && (v as HTMLVideoElement).paused && !v.getAttribute('src'))).toBe(true)
  expect(await primary?.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(swaps(page)).toBeVisible()
  await companion(page).evaluate(v => v.dispatchEvent(new Event('error')))
  await expect(companion(page)).toHaveCount(0)
  await expect(page.locator('.player-message')).toHaveCount(0)
  expect(await primary?.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  expect((await requests(page)).watch).toEqual(['twitchdev'])
})

test('a distant break does not fetch a preview and a seek into the break still opens it', async ({ page }) => {
  await openBreak(page, pod(22, 2))
  expect((await requests(page)).preview).toEqual([])
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 22.25 })
  await expect(swaps(page)).toBeVisible()
  await main(page).evaluate((v: HTMLVideoElement) => { v.pause() })
  await expect(companion(page)).toHaveCount(0)
  await expect(main(page)).toHaveJSProperty('paused', true)
})

test('the smaller picture sits above either chat column and becomes an inset on a phone or with chat hidden', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openBreak(page, pod(0, 24))
  await expect(swaps(page)).toBeVisible()
  const position = () => page.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect()
    const frame = box('.player')
    const chat = box('aside.chat')
    const heading = box('.chat-head')
    const small = box('.swap-pictures')
    const video = box(document.querySelector('.break-preview[data-size=large]') ? '.main-video' : '.break-preview')
    if (Math.abs(video.x - small.x) > 1 || Math.abs(video.y - small.y) > 1 ||
      Math.abs(video.width - small.width) > 1 || Math.abs(video.height - small.height) > 1) return 'detached'
    const hit = document.elementFromPoint(small.x + small.width / 2, small.y + small.height / 2)?.closest('.swap-pictures')
    if (!hit) return 'covered'
    if (small.left >= frame.left && small.right <= frame.right + 1 && small.top >= frame.top && small.bottom <= frame.bottom) {
      if (small.top - frame.top > 20 || frame.right - small.right > 56) return 'misplaced'
      const buttons = Array.from(document.querySelectorAll('.watch-actions button'))
      if (buttons.some(b => {
        const rect = b.getBoundingClientRect()
        return rect.left < small.right && rect.right > small.left && rect.top < small.bottom && rect.bottom > small.top
      })) return 'overlap'
      return 'inset'
    }
    if (Math.abs(small.bottom - heading.top) > 1 || Math.abs(small.x - chat.x) > 1 || Math.abs(small.width - chat.width) > 1) return 'outside'
    return small.x < frame.x ? 'left' : 'right'
  })
  await expect.poll(position, { timeout: 1300 }).toBe('right')
  await page.setViewportSize({ width: 1024, height: 720 })
  await expect.poll(position, { timeout: 1300 }).toBe('right')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Chat settings' }).click()
  await page.getByLabel('Chat on the left').check()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect.poll(position).toBe('left')
  await swaps(page).click()
  await expect.poll(position).toBe('left')
  await page.getByRole('button', { name: 'Hide chat', exact: true }).click()
  await expect.poll(position).toBe('inset')
  await page.getByRole('button', { name: 'Show chat', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(position).toBe('inset')
  await expect(swaps(page)).toBeInViewport({ ratio: 1 })
  await swaps(page).click()
  await expect(companion(page)).toHaveAttribute('data-size', 'large')
  await page.setViewportSize({ width: 320, height: 600 })
  await expect.poll(position).toBe('inset')
  expect((await requests(page)).preview).toEqual(['twitchdev'])
})

test('both pictures stay next to fullscreen chat through a swap', async ({ page }) => {
  await openBreak(page, pod(0, 24))
  test.skip(!await page.evaluate(() => document.fullscreenEnabled), 'Fullscreen API unavailable')
  await expect(swaps(page)).toBeVisible()
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click()
  await page.getByRole('button', { name: 'Show fullscreen chat' }).click()
  const clear = () => page.locator('.player').evaluate(node => {
    const box = (selector: string) => node.querySelector(selector)!.getBoundingClientRect()
    const room = box('aside.chat')
    const inset = box('.swap-pictures')
    const picture = box('.break-preview[data-size=large], .main-video:has(+ .break-preview[data-size=small])')
    return Math.abs(picture.right - room.left) <= 1 && inset.right <= picture.right &&
      inset.bottom <= picture.bottom + 1 && inset.top >= picture.top
  })
  await expect.poll(clear).toBe(true)
  await swaps(page).click()
  await expect(companion(page)).toHaveAttribute('data-size', 'small')
  await expect.poll(clear).toBe(true)
  expect((await requests(page)).preview).toEqual(['twitchdev'])
})

for (const response of ['refused', 'another break', 'high-only']) {
  test('keeps the original picture without looping if the preview is ' + response, async ({ page }) => {
    await openBreak(page, pod(0, 24), response)
    await expect.poll(async () => (await requests(page)).preview).toEqual(['twitchdev'])
    await expect(companion(page)).toHaveCount(0)
    await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 7000 }).toBeGreaterThan(20)
    expect(await requests(page)).toEqual({
      watch: ['twitchdev'], preview: ['twitchdev'], variants: response === 'another break' ?
        ['/preview/medium.m3u8', '/preview/low.m3u8'] : [],
    })
    await expect(page.locator('.player-message')).toHaveCount(0)
    await expect(main(page)).toHaveJSProperty('paused', false)
  })
}

test('Browse keeps an unfinished break lookup until the mini player closes', async ({ page }) => {
  await openBreak(page, pod(0, 24), 'pending')
  await expect.poll(async () => (await requests(page)).preview).toEqual(['twitchdev'])
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Return to channel' })).toBeVisible()
  await expect(companion(page)).toHaveCount(1)
  await expect(main(page)).toHaveJSProperty('paused', false)
  expect(await page.evaluate(() => Reflect.get(window, 'previewCancelled'))).toBeFalsy()
  await page.getByRole('button', { name: 'Close mini player' }).click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'previewCancelled'))).toBe(true)
  await expect(page.locator('.player video')).toHaveCount(0)
  expect((await requests(page)).preview).toEqual(['twitchdev'])
})

test('a channel ending during a break releases the companion and stops showing Live without restarting', async ({ page }) => {
  await openBreak(page, pod(0, 24))
  await expect(swaps(page)).toBeVisible()
  const log = await page.getByRole('log').elementHandle()
  await page.evaluate(() => Reflect.set(window, 'broadcastEnded', true))
  await expect(companion(page)).toHaveCount(0)
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 23.7; v.playbackRate = 1 })
  await expect(page.getByText('Channel is offline', { exact: true })).toBeVisible({ timeout: 2600 })
  await expect(page.locator('.channel-info .live-label')).toHaveCount(0)
  await expect(page.locator('.player a[href*="twitch.tv"]')).toHaveCount(0)
  expect((await requests(page)).watch).toEqual(['twitchdev'])
  await page.evaluate(() => Reflect.set(window, 'broadcastEnded', false))
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(swaps(page)).toBeVisible()
  expect((await requests(page)).watch).toEqual(['twitchdev', 'twitchdev'])
  expect(await log?.evaluate(feed => feed.isConnected)).toBe(true)
})

test('a rolling break preserves the full player quality and live timeline through the return', async ({ page }) => {
  const directory = 'tests/fixtures/media/rolling'
  const [header, ...parts] = readFileSync(directory + '/tiles.m3u8', 'utf8').replace('#EXT-X-ENDLIST', '').split(/(?=#EXTINF:)/)
  await page.setViewportSize({ width: 1260, height: 780 })
  await serve(page, 'dist', false, directory)
  let started: number | undefined
  for (const preview of [false, true]) {
    await page.route('**/fixture/' + (preview ? 'preview' : 'tiles') + '.m3u8', route => {
      started ??= Date.now()
      const first = Math.floor((Date.now() - started) / 1000)
      const range = '#EXT-X-DATERANGE:ID="break",CLASS="twitch-stitched-ad",START-DATE="' + at(15) + '",DURATION=5\n'
      const body = header!.replace('SEQUENCE:0', 'SEQUENCE:' + first) + '#EXT-X-PROGRAM-DATE-TIME:' + at(first) + '\n' +
        (preview ? '' : range) + parts.slice(first, first + 15).map((item, i) =>
          item.replace('1.000000,', '1.000000,' + (preview || i + first < 15 || i + first >= 20 ? 'live' : 'ad'))).join('')
      return route.fulfill({ body })
    })
  }
  await page.addInitScript(() => { Object.assign(window, { channelPage: true, liveQualities: true }) })
  await page.goto('/#/live/twitchdev')
  const video = main(page)
  const first = await video.elementHandle()
  const quality = () => page.evaluate(() => ((Reflect.get(window, 'mediaVisits') ?? []) as { pathname: string }[])
    .map(v => v.pathname).filter(p => p === '/live/tiles.mp4' || p === '/live/second.mp4'))
  await expect.poll(async () => (await quality()).at(-1)).toBe('/live/second.mp4')
  await expect(swaps(page)).toBeVisible({ timeout: 7000 })
  const baseline = (await quality()).length
  await expect(swaps(page)).toHaveCount(0, { timeout: 8500 })
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(20)
  const during = (await quality()).slice(baseline)
  expect(during.length).toBeGreaterThan(1)
  expect([...new Set(during)]).toEqual(['/live/second.mp4'])
  expect(await first!.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  expect(await requests(page)).toEqual({ watch: ['twitchdev'], preview: ['twitchdev'], variants: ['/preview/medium.m3u8'] })
})

const pipButton = (page: Page) => page.getByRole('button', { name: 'Picture in picture', exact: true })
const floating = (page: Page) => page.evaluate(() => document.pictureInPictureElement?.className ?? '')
const pipSource = (page: Page) => page.evaluate(() => {
  const el = document.pictureInPictureElement as HTMLElement | null
  return el?.className === 'pip-mirror' ? el.dataset.source ?? '' : el?.className ?? ''
})

test('native PiP keeps the large live picture across a break, Browse and return', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native video PiP requires Chromium in this suite')
  await openBreak(page, pod(20, 2))
  await page.getByRole('button', { name: 'Over-screen chat messages', exact: true }).click()
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 16 })
  await main(page).hover()
  await pipButton(page).click()
  await expect.poll(() => floating(page)).toBe('pip-mirror')
  expect(page.context().pages()).toHaveLength(1)
  await expect.poll(() => pipSource(page)).toBe('main')
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Return to channel' })).toBeVisible()
  await expect(page.locator('.over-screen')).toBeAttached()
  await expect(page.locator('.watch.mini aside.chat')).toBeHidden({ timeout: 1000 })
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 20.1 })
  await expect(companion(page)).toHaveAttribute('data-size', 'large', { timeout: 3100 })
  await expect.poll(() => pipSource(page)).toBe('preview')
  await expect.poll(() => companion(page).evaluate((v: HTMLVideoElement) => !v.paused && v.videoWidth > 0)).toBe(true)
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 22.1 })
  await expect(companion(page)).toHaveCount(0)
  await expect.poll(() => pipSource(page)).toBe('main')
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.getByRole('button', { name: 'Return to channel' }).click()
  await expect(page.locator('.player .over-screen')).toBeAttached()
  await page.getByRole('button', { name: 'Return video to tab' }).click()
  await expect.poll(() => floating(page)).toBe('')
  await expect(main(page)).toHaveJSProperty('paused', false)
  await expect(page.locator('.player .over-screen')).toBeVisible()
  expect((await requests(page)).watch).toEqual(['twitchdev'])
})

test('closing native PiP returns the same live picture to the mini player during a break', async ({ page }) => {
  await openBreak(page, pod(0, 24))
  await expect(companion(page)).toHaveAttribute('data-size', 'large')
  await pipButton(page).click()
  await expect.poll(() => pipSource(page)).toBe('preview')
  const picture = (await companion(page).elementHandle())!
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Return to channel' })).toBeVisible()
  expect(await picture.evaluate(el => el.isConnected)).toBe(true)
  expect(await pipSource(page)).toBe('preview')
  await page.evaluate(() => document.exitPictureInPicture())
  const time = await main(page).evaluate((v: HTMLVideoElement) => v.currentTime)
  await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(time + .2)
  await expect(companion(page)).toHaveAttribute('data-size', 'large')
  expect(await picture.evaluate(el => el.isConnected && !(el as HTMLVideoElement).paused)).toBe(true)
  expect(await floating(page)).toBe('')
  await expect(main(page)).toHaveJSProperty('paused', false)
  expect((await requests(page)).preview).toEqual(['twitchdev'])
})

test('native PiP opened in the mini player still follows the live picture when a break starts', async ({ page }) => {
  await openBreak(page, pod(20, 4))
  // Keep the main picture just before the break until the new mini player
  // preview has fully aligned with it. A seek then changes that target.
  await main(page).evaluate((v: HTMLVideoElement) => { v.playbackRate = .25; v.currentTime = 18.5 })
  await page.locator('.player').press('i')
  await expect(page.locator('.watch.mini')).toBeVisible()
  await pipButton(page).click()
  await expect.poll(() => pipSource(page)).toBe('main')
  await expect.poll(() => companion(page).evaluate((v: HTMLVideoElement) =>
    !v.seeking && v.readyState >= 3 && v.getVideoPlaybackQuality().totalVideoFrames > 4 && v.currentTime > 18.4
  )).toBe(true)
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 20.1 })
  await expect.poll(() => pipSource(page), { timeout: 3000 }).toBe('preview')
  await page.getByRole('button', { name: 'Return to channel' }).click()
  await expect(page.getByRole('log')).toBeVisible()
  expect(await pipSource(page)).toBe('preview')
  await page.evaluate(() => document.exitPictureInPicture())
})

test('native PiP that came along from another channel follows the live picture from the mini player too', async ({ page }) => {
  await openBreak(page, live)
  await pipButton(page).click()
  await expect.poll(() => pipSource(page)).toBe('main')
  await page.route('**/fixture/tiles.m3u8', route => route.fulfill({ body: pod(20, 4) }))
  await page.evaluate(() => { location.hash = '#/live/studio' })
  await expect.poll(async () => (await requests(page)).watch).toEqual(['twitchdev', 'studio'])
  await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(17)
  await main(page).evaluate((v: HTMLVideoElement) => { v.playbackRate = .25; v.currentTime = 18.5 })
  await page.locator('.player').press('i')
  await expect(page.locator('.watch.mini')).toBeVisible()
  await expect.poll(() => companion(page).evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 3 && v.currentTime > 18.4)).toBe(true)
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 20.1 })
  await expect.poll(() => pipSource(page), { timeout: 3000 }).toBe('preview')
  await page.evaluate(() => document.exitPictureInPicture())
})

test('a browser PiP request that lands on the ad after handoff follows the live picture', async ({ page }) => {
  await openBreak(page, pod(0, 24))
  await expect(companion(page)).toHaveAttribute('data-size', 'large')
  // Browser controls can choose the first video even though it is now the inset.
  await main(page).evaluate(async (video: HTMLVideoElement) => { await video.requestPictureInPicture() })
  await expect.poll(() => floating(page), { timeout: 1600 }).toBe('break-preview')
  await expect(companion(page)).toHaveAttribute('data-size', 'large')
  await page.evaluate(() => document.exitPictureInPicture())
  await expect.poll(() => floating(page)).toBe('')
  await main(page).evaluate(v => v.dispatchEvent(new Event('timeupdate')))
  expect(await floating(page)).toBe('')
  expect((await requests(page)).preview).toEqual(['twitchdev'])
})

test('a late PiP arrival respects a manual choice of the other picture', async ({ page }) => {
  await openBreak(page, pod(0, 24))
  await swaps(page).click()
  await expect(companion(page)).toHaveAttribute('data-size', 'small')
  await companion(page).evaluate(async (video: HTMLVideoElement) => { await video.requestPictureInPicture() })
  await expect.poll(() => floating(page), { timeout: 1600 }).toBe('main-video')
  await expect(companion(page)).toHaveAttribute('data-size', 'small')
  await page.evaluate(() => document.exitPictureInPicture())
})

test('the next playback update repairs a missed PiP entry without a second preview', async ({ page }) => {
  await openBreak(page, pod(0, 24))
  await expect(companion(page)).toHaveAttribute('data-size', 'large')
  await main(page).evaluate(async (video: HTMLVideoElement) => {
    video.addEventListener('enterpictureinpicture', event => event.stopImmediatePropagation(), { capture: true, once: true })
    await video.requestPictureInPicture()
    video.dispatchEvent(new Event('timeupdate'))
  })
  await expect.poll(() => floating(page), { timeout: 1500 }).toBe('break-preview')
  expect((await requests(page)).preview).toEqual(['twitchdev'])
  await page.evaluate(() => document.exitPictureInPicture())
})

test('an interrupted transfer retries once while the same PiP window is still open', async ({ page }) => {
  await openBreak(page, pod(20, 4))
  await main(page).evaluate(async (video: HTMLVideoElement) => { await video.requestPictureInPicture() })
  await expect.poll(() => floating(page)).toBe('main-video')
  await page.evaluate(() => {
    const native = HTMLVideoElement.prototype.requestPictureInPicture
    HTMLVideoElement.prototype.requestPictureInPicture = function () {
      const n = 1 + (Reflect.get(window, 'switchAttempts') ?? 0)
      Reflect.set(window, 'switchAttempts', n)
      if (n === 1) return Promise.reject(new DOMException('Transition in progress', 'AbortError'))
      return native.call(this)
    }
    document.querySelector('video')!.currentTime = 20.1
  })
  await expect.poll(() => floating(page), { timeout: 2500 }).toBe('break-preview')
  await expect(companion(page)).toHaveAttribute('data-size', 'large')
  expect(await page.evaluate(() => Reflect.get(window, 'switchAttempts'))).toBe(2)
  await page.evaluate(() => document.exitPictureInPicture())
})

test('native picture-in-picture follows a live break in a background tab and returns to the primary video', async ({ page }) => {
  await openBreak(page, pod(20, 4))
  const video = main(page)
  await pipButton(page).click()
  await expect.poll(() => pipSource(page)).toBe('main')
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    document.querySelector('video')!.currentTime = 20.1
  })
  await expect.poll(() => pipSource(page), { timeout: 3000 }).toBe('preview')
  await expect(companion(page)).toHaveAttribute('data-size', 'large')
  await companion(page).evaluate(v => v.dispatchEvent(new Event('error')))
  await expect.poll(() => pipSource(page)).toBe('main')
  await expect(video).toHaveJSProperty('paused', false)
  await page.evaluate(() => document.exitPictureInPicture())
})

test('opening picture-in-picture mid-break uses the large picture and respects swaps and closure', async ({ page }) => {
  await openBreak(page, pod(0, 24))
  await expect(swaps(page)).toBeVisible()
  await pipButton(page).click()
  await expect.poll(() => pipSource(page), { timeout: 2000 }).toBe('preview')
  await swaps(page).click()
  await expect.poll(() => pipSource(page)).toBe('main')
  await swaps(page).click()
  await expect.poll(() => pipSource(page)).toBe('preview')
  await pipButton(page).click()
  await expect.poll(() => floating(page)).toBe('')
  await main(page).evaluate((v: HTMLVideoElement) => v.pause())
  await expect(companion(page)).toHaveCount(0)
  expect(await floating(page)).toBe('')
})

test('pausing the floating live picture pauses the main timeline and keeps the window', async ({ page }) => {
  await openBreak(page, pod(0, 24))
  await expect(swaps(page)).toBeVisible()
  await pipButton(page).click()
  await expect.poll(() => pipSource(page)).toBe('preview')
  await page.locator('video.pip-mirror').evaluate((video: HTMLVideoElement) => video.pause())
  await expect(main(page)).toHaveJSProperty('paused', true, { timeout: 1500 })
  await expect.poll(() => pipSource(page)).toBe('main')
  await expect(companion(page)).toHaveCount(0)
  await page.evaluate(() => document.exitPictureInPicture())
})

test('a short buffer refill keeps the live PiP window, a sustained stall goes back to the primary', async ({ page }) => {
  await openBreak(page, pod(0, 24))
  await expect(swaps(page)).toBeVisible()
  await pipButton(page).click()
  await expect.poll(() => pipSource(page)).toBe('preview')
  const video = await companion(page).elementHandle()
  await video!.evaluate(async el => {
    el.dispatchEvent(new Event('waiting'))
    await new Promise(resolve => setTimeout(resolve, 90))
    el.dispatchEvent(new Event('playing'))
  })
  expect(await pipSource(page)).toBe('preview')
  await video!.evaluate(el => el.dispatchEvent(new Event('waiting')))
  await expect.poll(() => pipSource(page), { timeout: 1800 }).toBe('main')
  await expect(companion(page)).toHaveCount(0)
  await page.evaluate(() => document.exitPictureInPicture())
})

for (const next of ['the same stream once it is back', 'another channel']) {
  test('after a break that is cut short the PiP window goes on with ' + next, async ({ page }) => {
    await openBreak(page, pod(0, 24))
    await expect(swaps(page)).toBeVisible()
    await pipButton(page).click()
    await expect.poll(() => pipSource(page)).toBe('preview')
    await page.route('**/fixture/tiles.m3u8', route => route.fulfill({ body: live }))
    if (next === 'another channel') await page.evaluate(() => { location.hash = '#/live/studio' })
    else await main(page).evaluate(video => { video.dispatchEvent(new Event('error')) })
    await expect.poll(() => pipSource(page), { timeout: 15_000 }).toBe('main')
    await expect(main(page)).toHaveJSProperty('paused', false)
    await page.evaluate(() => document.exitPictureInPicture())
  })
}

test('the PiP window closes with its player', async ({ page }) => {
  await choose(page, { keepPlaying: false })
  await openBreak(page, live)
  await pipButton(page).click()
  await expect.poll(() => floating(page)).toBe('pip-mirror')
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect(main(page)).toHaveCount(0)
  await expect.poll(() => floating(page)).toBe('')
})

test('a browser that refuses the PiP switch keeps the primary picture and sound selected', async ({ page }) => {
  await openBreak(page, pod(20, 4))
  await main(page).evaluate(async (video: HTMLVideoElement) => { await video.requestPictureInPicture() })
  await expect.poll(() => floating(page)).toBe('main-video')
  await page.evaluate(() => {
    HTMLVideoElement.prototype.requestPictureInPicture = () => Promise.reject(new DOMException('Denied', 'NotAllowedError'))
    document.querySelector('video')!.currentTime = 20.1
  })
  await expect(swaps(page)).toBeVisible()
  await expect(companion(page)).toHaveAttribute('data-size', 'small', { timeout: 1200 })
  expect(await floating(page)).toBe('main-video')
  await page.evaluate(() => document.exitPictureInPicture())
})
