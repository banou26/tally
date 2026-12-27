import { expect, test, type Page } from '@playwright/test'
import { button, clocks, main, picture, play, position, reads, status } from './continuity'
import { choose } from './fixture'

test('a break goes on from the recording, which gets no break', async ({ page }) => {
  const asked: number[] = []
  page.on('request', request => { if (request.url().includes('/clock/recording.m3u8')) asked.push(Date.now()) })
  await play(page, { start: 14, end: 24, recording: 'public', anotherBreak: true })
  await page.getByLabel('Volume', { exact: true }).fill('0.6')
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(main(page)).toHaveJSProperty('muted', true)
  const [red, blue] = await clocks(page)
  expect(red! - blue!).toBeGreaterThan(8)
  expect(red! - blue!).toBeLessThan(15)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 19_000 })
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect(await page.evaluate(() => Reflect.get(window, 'clockStats').longestGap)).toBeLessThan(1500)
  // The playlist grows by ten seconds and names twelve as its target duration. Waiting that long would miss its next step.
  expect(asked.length).toBeGreaterThan(2)
  expect(Math.max(...asked.slice(1).map((at, i) => at - asked[i]!))).toBeLessThan(6000)
  expect(await reads(page)).toEqual([])
})

test('the recording goes back as far as the viewer, past the reach of a simultaneous stream', async ({ page }) => {
  await play(page, { windowSegments: 15, start: 4, recording: 'public', anotherBreak: true })
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  // Six seconds from the live edge for the viewer, eighteen for the recording.
  const [red, blue] = await clocks(page)
  expect(red! - blue!).toBeGreaterThan(11)
  expect(red! - blue!).toBeLessThan(13)
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime -= 8 })
  await expect.poll(async () => {
    const [back, live] = await clocks(page).catch(() => [])
    return red! - back! > 4 && Math.abs(back! - live! - (red! - blue!)) < 1
  }).toBe(true)
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  expect(await reads(page)).toEqual([])
})

const rewindIntoBreak = async (page: Page, mini: boolean) => {
  await play(page, { windowSegments: 15, start: 8, end: 16, recording: 'public', anotherBreak: true })
  await expect.poll(() => position(page)).toBeGreaterThan(22)
  if (mini) {
    await page.locator('.player').press('i')
    await expect(page.locator('.watch.mini')).toBeVisible()
  }
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 5 })
  await expect(picture(page)).toBeVisible({ timeout: 9000 })
  const [red, blue] = await clocks(page)
  expect(Math.abs(red! - blue!)).toBeLessThan(1.5)
}

test('a viewer who already watches further back gets the recording at their own moment', async ({ page }) => {
  await rewindIntoBreak(page, false)
})

test('a break reached behind live in the mini player uses a small recording at the viewer’s position', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'recordingLevels', [160, 360, 480, 720, 1080]))
  await rewindIntoBreak(page, true)
  const heights = await page.evaluate(() => (Reflect.get(window, 'recordingReads') as string[]).map(path => Number(path.split('/')[2])))
  expect(heights.length).toBeGreaterThan(0)
  expect(Math.max(...heights)).toBeLessThanOrEqual(360)
  await expect(main(page)).toHaveJSProperty('muted', true)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 12_000 })
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect(await reads(page)).toEqual([])
})

test('a viewer behind the listed segments gets the main video back right after the break', async ({ page }) => {
  // The second list already begins at 16 seconds.
  await play(page, { end: 12, shiftLiveTarget: true, recording: 'public', anotherBreak: true })
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  await main(page).evaluate((v: HTMLVideoElement) => {
    // More updates than a browser sends, so that one always lands between two segments.
    setInterval(() => v.dispatchEvent(new Event('timeupdate')), 10)
    new MutationObserver(() => { if (v.dataset.breakState === 'original_restored') Reflect.set(window, 'restoredAt', v.currentTime) })
      .observe(v, { attributeFilter: ['data-break-state'] })
  })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'restoredAt')), { timeout: 12_000 }).toBeGreaterThan(13.9)
  expect(await page.evaluate(() => Reflect.get(window, 'restoredAt'))).toBeLessThan(14.5)
})

test('the next break asks for the recording again', async ({ page }) => {
  await play(page, { start: 12, end: 16, again: [24, 32], recording: 'refused' })
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 9000 })
  await page.evaluate(() => Reflect.set(window, 'recordingStatus', 0))
  await expect(picture(page)).toBeVisible({ timeout: 9000 })
  const [red, blue] = await clocks(page)
  expect(red! - blue!).toBeGreaterThan(8)
  expect(await reads(page)).toEqual(['twitchdev'])
})

const holdRecording = async (page: Page, recover = false) => {
  await page.addInitScript(recover => {
    const hold = (event: Event) => {
      const video = event.target
      if (!(video instanceof HTMLVideoElement) || !video.matches('.break-preview') || video.seeking ||
        video.readyState < 3 || video.paused || Reflect.has(window, 'stuckRecording')) return
      const attempts: number[] = []
      Reflect.set(window, 'stuckRecording', attempts)
      // Simulate a decoder that reports playing but stays on the initial seek.
      // The seek itself moves the clock once. A frame still has to follow it.
      let at = video.currentTime
      Object.defineProperty(video, 'currentTime', {
        configurable: true, get: () => at, set(value: number) {
          attempts.push(value - at)
          if (recover) {
            Reflect.deleteProperty(video, 'currentTime')
            video.currentTime = value
            return
          }
          at = value
          video.dispatchEvent(new Event('timeupdate'))
        },
      })
    }
    for (const type of ['playing', 'timeupdate', 'seeked']) document.addEventListener(type, hold, true)
  }, recover)
}

test('a delayed first frame resumes at the rewound viewer’s position in the mini player', async ({ page }) => {
  await holdRecording(page, true)
  await rewindIntoBreak(page, true)
  const attempts = await page.evaluate(() => Reflect.get(window, 'stuckRecording') as number[])
  expect(attempts).toHaveLength(1)
  expect(attempts[0]).toBeGreaterThan(1)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(main(page)).toHaveJSProperty('muted', true)
})

test('a fully buffered recording stuck on its first frame gets one retry and must move before taking sound', async ({ page }) => {
  await holdRecording(page)
  // Playback begins at 24s. A break ending at 26s can finish between observing the retry and checking its sound.
  await play(page, { windowSegments: 15, start: 4, end: 32, recording: 'public', anotherBreak: true })
  await page.getByLabel('Volume', { exact: true }).fill('0.6')
  const attempts = () => page.evaluate(() => Reflect.get(window, 'stuckRecording') as number[] | undefined)
  await expect.poll(attempts, { timeout: 6500 }).toEqual([expect.closeTo(0.1, 3)])
  const preview = page.locator('video.break-preview')
  await expect(preview).toHaveJSProperty('muted', true)
  await expect(picture(page)).toHaveCount(0)
  await preview.evaluate(video => Reflect.deleteProperty(video, 'currentTime'))
  await expect(picture(page)).toBeVisible()
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect(await attempts()).toHaveLength(1)
  expect(await reads(page)).toEqual([])
})

test('the recording stays as small as the quality the viewer chose', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'recordingLevels', [160, 360, 480, 720, 1080]))
  await choose(page, { quality: 160 })
  await play(page, { start: 14, recording: 'public', anotherBreak: true })
  await expect(picture(page)).toBeVisible({ timeout: 9000 })
  expect(await page.evaluate(() => [...new Set((Reflect.get(window, 'recordingReads') as string[]).map(path => path.split('/')[2]))])).toEqual(['160'])
})

test('a server that asks for a pause gets one, for both pictures', async ({ page }) => {
  await play(page, { recording: 'limited' })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  expect(await reads(page)).toEqual([])
})

test('one interrupted request does not cost the recording', async ({ page }) => {
  await play(page, { start: 14, recording: 'interrupted', anotherBreak: true })
  await expect(picture(page)).toBeVisible({ timeout: 9000 })
  expect(await reads(page)).toEqual([])
})

test('the recording goes on while the main video waits for data', async ({ page }) => {
  const resume = Promise.withResolvers<void>()
  page.once('close', () => resume.resolve())
  await play(page, { end: 18, recording: 'public', anotherBreak: true, resumePrimary: resume.promise })
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 9000 }).toBeLessThan(3)
  // A simultaneous stream gets four seconds, since it cannot stay in step with a video that stands still.
  await page.waitForTimeout(5000)
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  await expect(picture(page)).toHaveJSProperty('paused', false)
  resume.resolve()
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 7000 })
  expect(await reads(page)).toEqual([])
})

test('a viewer who comes back to the live point gets the simultaneous stream again where the recording is refused', async ({ page }) => {
  await play(page, { windowSegments: 15, start: 4, recording: 'refused' })
  await expect(picture(page)).toBeVisible({ timeout: 9000 })
  const live = await position(page)
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 8 })
  await expect(page.locator('.break-preview')).toBeHidden()
  await main(page).evaluate((v: HTMLVideoElement, live) => { v.currentTime = live }, live)
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
})

test('a swap lasts when the simultaneous stream takes over from the recording', async ({ page }) => {
  await play(page, { recording: 'public' })
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await button(page, 'Swap pictures').click()
  const inset = page.locator('.break-preview[data-size="small"]')
  await expect(main(page)).toHaveJSProperty('muted', false)
  await main(page).evaluate(video => video.addEventListener('volumechange', () => {
    if ((video as HTMLVideoElement).muted) Reflect.set(window, 'silenced', true)
  }))
  await inset.evaluate(video => video.dispatchEvent(new Event('error')))
  await expect.poll(() => reads(page)).toEqual(['twitchdev'])
  await expect(inset).toBeVisible({ timeout: 7500 })
  await expect(inset).toHaveJSProperty('muted', true)
  expect(await page.evaluate(() => Reflect.get(window, 'silenced'))).toBeUndefined()
})

for (const recording of ['refused', 'finished', 'silent', 'muted'] as const) {
  test('the simultaneous stream takes over from a recording that is ' + recording, async ({ page }) => {
    await play(page, { start: 14, recording })
    // The first picture on the screen is already the simultaneous one.
    await expect(picture(page)).toBeVisible({ timeout: 12_000 })
    const [red, blue] = await clocks(page)
    expect(Math.abs(red! - blue!)).toBeLessThan(1)
    expect(await reads(page)).toEqual(['twitchdev'])
    await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
    await expect(picture(page)).toHaveJSProperty('muted', false)
    await expect(main(page)).toHaveJSProperty('muted', true)
  })
}
