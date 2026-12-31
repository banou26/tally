import { expect, test, type Locator, type Page } from '@playwright/test'
import { button, clocks, inStep, main, picture, play, position, reads, soundHeld, status } from './continuity'
import { choose } from './fixture'

const advanced = async (page: Page) => {
  await page.locator('.player').hover({ position: { x: 12, y: 72 } })
  await button(page, 'Player settings').click()
  await button(page, 'Advanced').click()
  return page.getByLabel('Live during breaks', { exact: true })
}

const sample = (page: Page) => page.locator('.player').evaluate(root =>
  Array.from(root.querySelectorAll('video'), video => ({
    time: video.currentTime, frames: video.getVideoPlaybackQuality().totalVideoFrames, volume: video.volume,
    muted: video.muted, paused: video.paused, ready: video.readyState, width: video.videoWidth,
  })))

const startMeter = async (page: Page, browserName: string) => {
  // Routing an MSE element into Web Audio returns silence on Apple WebKit and actually
  // mutes the element on WebKitGTK. That mute would follow the viewer into the next break.
  const native = browserName === 'webkit'
  if (!native) await page.evaluate(() => document.addEventListener('click', () => {
    const context = new AudioContext()
    Reflect.set(window, 'testMeter', context)
    void context.resume()
  }, { once: true }))
  await page.getByLabel('Volume', { exact: true }).click()
  if (!native) await expect.poll(() => page.evaluate(() => Reflect.get(window, 'testMeter')?.state)).toBe('running')
  return async (locator: Locator, color: 'blue' | 'red', volume: number) => {
    const hz = native ? undefined : await tone(locator)
    if (hz !== undefined) expect(Math.abs(hz - (color === 'blue' ? 880 : 440))).toBeLessThan(24)
    const read = () => locator.evaluate((v: HTMLVideoElement, native) => {
      const paint = document.createElement('canvas').getContext('2d')!
      paint.drawImage(v, 0, 0)
      const pixel = paint.getImageData(4, 4, 1, 1).data
      const playing = (video: HTMLVideoElement) => !video.paused && !video.muted && video.volume > 0
      return {
        color: pixel[0]! > pixel[2]! ? 'red' : 'blue', volume: v.volume, playing: playing(v), time: v.currentTime,
        sources: Array.from(v.closest('.player')!.querySelectorAll('video')).filter(playing).length,
        track: native ? Reflect.get(v, 'audioTracks')?.[0]?.enabled : undefined,
      }
    }, native)
    const first = await read()
    const output = { color, volume: expect.closeTo(volume, 3), playing: true, sources: 1 }
    expect(first).toMatchObject(output)
    if (native) {
      expect(first.track).toBe(true)
      await expect.poll(async () => {
        const next = await read()
        return { ...next, advanced: next.time > first.time + 0.2 }
      }, { timeout: 1800 }).toMatchObject({ ...output, track: true, advanced: true })
    }
    return { ...first, hz }
  }
}

// Sample the strongest tone. Prefer a passive capture. A routed element
// stays connected at unity gain to the muted test device for the rest of its lifetime.
const tone = (locator: Locator) => locator.evaluate(async (video: HTMLVideoElement) => {
  const context = Reflect.get(window, 'testMeter') as AudioContext
  const capture = (video as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream?.()
  const routed = Reflect.get(video, 'meterSource') as MediaElementAudioSourceNode | undefined
  const source = capture ? context.createMediaStreamSource(capture) : routed ?? context.createMediaElementSource(video)
  if (!capture && !routed) {
    source.connect(context.destination)
    Reflect.set(video, 'meterSource', source)
  }
  const meter = context.createAnalyser()
  source.connect(meter)
  try {
    meter.fftSize = 4096
    const bins = new Float32Array(meter.frequencyBinCount)
    let hz = 0
    for (let step = 0; step < 16; step++) {
      await new Promise(resolve => setTimeout(resolve, 50))
      meter.getFloatFrequencyData(bins)
      const peak = Math.max(...bins)
      if (peak > -78) {
        hz = bins.indexOf(peak) * context.sampleRate / meter.fftSize
        break
      }
    }
    return Math.round(hz)
  } finally {
    source.disconnect(meter)
    capture?.getTracks().forEach(track => track.stop())
  }
}, undefined, { timeout: 2800 })

const background = (page: Page, hidden: boolean) => page.evaluate(hidden => {
  // Playwright forces its Firefox documents active even when a second tab is in front.
  if (hidden) Object.defineProperty(document, 'hidden', { value: true, configurable: true })
  else Reflect.deleteProperty(document, 'hidden')
  document.dispatchEvent(new Event('visibilitychange'))
}, hidden)

test('changing visibility keeps the same audible preview and one request until pause', async ({ page }) => {
  await play(page)
  await page.getByLabel('Volume', { exact: true }).fill('0.45')
  await expect(picture(page)).toHaveJSProperty('muted', false)
  const first = await picture(page).elementHandle()
  for (const hidden of [true, false, true]) {
    const at = await position(page)
    await background(page, hidden)
    await expect.poll(() => position(page)).toBeGreaterThan(at + 0.35)
    expect(await first!.evaluate((v: HTMLVideoElement) => v.isConnected && !v.muted && !v.paused)).toBe(true)
    await expect(main(page)).toHaveJSProperty('muted', true)
  }
  expect(await reads(page)).toEqual(['twitchdev'])
  await main(page).evaluate((v: HTMLVideoElement) => v.pause())
  await expect(page.locator('.break-preview')).toBeHidden()
  expect(await first!.evaluate((v: HTMLVideoElement) => v.paused && !v.getAttribute('src'))).toBe(true)
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect((await sample(page))[0]!.volume).toBeCloseTo(0.45, 3)
})

for (const when of ['on handoff', 'after unmuting']) {
  test('a background preview keeps playing with sound ' + when, async ({ page }) => {
    const muted = when === 'after unmuting'
    if (muted) await choose(page, { muted: true })
    await play(page, { end: 30 })
    if (muted) {
      await expect(picture(page)).toHaveJSProperty('muted', true)
      // A slow decoder can take over six seconds to play the muted interval.
      // Require both clocks and the visible picture to advance before enabling sound.
      const [start, silent] = await sample(page)
      await expect.poll(async () => {
        const [primary, preview] = await sample(page)
        if (!preview?.muted || preview.paused || preview.frames <= silent!.frames) return 0
        return Math.min(primary!.time - start!.time, preview.time - silent!.time)
      }, { timeout: 10_000, intervals: [150] }).toBeGreaterThan(3.25)
    }
    await page.getByLabel('Volume', { exact: true }).fill('0.6')
    await expect(picture(page)).toHaveJSProperty('muted', false)
    const preview = await picture(page).elementHandle()
    const [initial, live] = await sample(page)
    await background(page, true)
    await expect.poll(() => position(page), { timeout: 8000, intervals: [150] }).toBeGreaterThan(initial!.time + 3.5)
    expect(await preview!.evaluate((v: HTMLVideoElement) => v.isConnected && !v.muted && !v.paused)).toBe(true)
    const [primary, current] = await sample(page)
    expect(primary!.muted).toBe(true)
    expect(current!.volume).toBeCloseTo(0.6, 3)
    expect(current!.time).toBeGreaterThan(live!.time + 0.3)
    expect(current!.frames).toBeGreaterThan(live!.frames)
    const [red, blue] = await clocks(page)
    expect(Math.abs(red! - blue!)).toBeLessThan(2.5)
    await background(page, false)
    expect(await preview!.evaluate(node => node.isConnected)).toBe(true)
    expect(await reads(page)).toEqual(['twitchdev'])
  })
}

test('a hidden muted tab waits for audible playback before requesting the live feed', async ({ page }) => {
  await play(page, { start: 14 })
  await page.getByLabel('Volume', { exact: true }).fill('0')
  await background(page, true)
  // Default polling eventually skips a full second, including the last
  // fraction of the muted interval when playback starts just past 8s.
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.main-video')?.currentTime ?? 0) > 14.3,
    undefined, { polling: 40, timeout: 12_000 })
  expect(await reads(page)).toEqual([])
  await page.getByLabel('Volume', { exact: true }).fill('0.65')
  await expect(picture(page)).toHaveJSProperty('muted', false, { timeout: 3500 })
  await expect(main(page)).toHaveJSProperty('muted', true)
  await page.getByLabel('Volume', { exact: true }).fill('0')
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect(main(page)).toHaveJSProperty('muted', true)
  await expect(main(page)).toHaveJSProperty('volume', 0)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a delayed preview is ready before the break but swaps picture and audio only at its boundary', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.set(window, 'previewDelay', 900)
    const marks = { warm: 0, picture: 0, audio: 0, earlyMute: false, reused: false }
    Reflect.set(window, 'handoff', marks)
    let warmed: HTMLVideoElement | undefined
    document.addEventListener('playing', event => {
      const el = event.target
      if (!(el instanceof HTMLVideoElement) || !el.matches('.break-preview')) return
      const main = document.querySelector<HTMLVideoElement>('.main-video')!
      if (el.muted && !el.dataset.size && !main.muted) {
        marks.warm ||= main.currentTime
        warmed = el
      }
    }, true)
    document.addEventListener('volumechange', () => {
      const main = document.querySelector<HTMLVideoElement>('.main-video')
      const preview = document.querySelector<HTMLVideoElement>('.break-preview')
      if (!main || !preview) return
      if (main.currentTime < 13.98 && main.muted) marks.earlyMute = true
      if (main.muted && !preview.muted) marks.audio ||= main.currentTime
    }, true)
    new MutationObserver(() => {
      const preview = document.querySelector<HTMLVideoElement>('.break-preview[data-size="large"]')
      if (!preview || marks.picture) return
      marks.picture = document.querySelector<HTMLVideoElement>('.main-video')!.currentTime
      marks.reused = preview === warmed
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-size'] })
  })
  await play(page, { start: 14, end: 22 })
  await page.getByLabel('Volume', { exact: true }).fill('0.6')
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'handoff').audio)).toBeGreaterThan(0)
  const marks = await page.evaluate(() => ({ ...Reflect.get(window, 'handoff'), request: Reflect.get(window, 'previewRequestTime') }))
  console.log('Break starts at 14s', marks)
  expect(marks.request).toBeGreaterThanOrEqual(11.49)
  expect(marks.request).toBeLessThan(13)
  expect(marks.warm).toBeGreaterThan(marks.request)
  expect(marks.warm).toBeLessThan(14)
  expect(marks.earlyMute).toBe(false)
  expect(marks.reused).toBe(true)
  for (const at of [marks.picture, marks.audio]) {
    expect(at).toBeGreaterThanOrEqual(13.98)
    expect(at).toBeLessThan(14.4)
  }
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('pausing before an announced break cancels its pending preview without touching audio', async ({ page }) => {
  await play(page, { start: 14, pending: true })
  await expect.poll(() => reads(page), { intervals: [100] }).toHaveLength(1)
  expect(await position(page)).toBeLessThan(14)
  const before = (await sample(page))[0]!.muted
  await main(page).evaluate(v => (v as HTMLVideoElement).pause())
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'previewCancelled'))).toBe(true)
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect(main(page)).toHaveJSProperty('muted', before)
  await expect(status(page)).toHaveCount(0)
})

test('a refused early lookup stays refused as the break starts', async ({ page }) => {
  await play(page, { start: 14, failure: 403 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  expect(await position(page)).toBeLessThan(14)
  await expect.poll(() => position(page), { timeout: 7500 }).toBeGreaterThan(16)
  await expect(page.locator('.break-preview')).toBeHidden()
  expect(await reads(page)).toEqual(['twitchdev'])
  await expect(main(page)).toHaveJSProperty('paused', false)
})

test('a cold break holds sound only while loading and hands the chosen volume to the live picture', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'previewDelay', 800))
  await play(page)
  await expect(status(page)).toHaveAttribute('data-break-state', 'ad_detected')
  await page.getByLabel('Volume', { exact: true }).fill('0.53')
  await soundHeld(page)
  await expect(button(page, 'Mute')).toBeVisible()
  await expect(picture(page)).toBeVisible()
  const [primary, preview] = await sample(page)
  expect(primary!.muted).toBe(true)
  expect(preview!.muted).toBe(false)
  expect(preview!.volume).toBeCloseTo(0.53, 4)
})

test('the mini player keeps one audible live picture through Browse and restore during a break', async ({ page, browserName }) => {
  await choose(page, { overScreen: { enabled: true } })
  await play(page)
  const measure = await startMeter(page, browserName)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  const sources = () => page.locator('.player video').evaluateAll(nodes => nodes.map(node => (node as HTMLVideoElement).currentSrc))
  const original = await sources()
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect(page.locator('.watch.mini .break-preview[data-size=large]')).toBeVisible()
  await expect(main(page)).toHaveCSS('opacity', '0')
  await expect(button(page, 'Swap pictures')).toBeHidden()
  await page.getByLabel('Volume', { exact: true }).fill('0.37')
  await measure(picture(page), 'blue', 0.37)
  await page.setViewportSize({ width: 390, height: 844 })
  const bounds = await picture(page).boundingBox()
  expect(bounds!.width).toBeLessThanOrEqual(140)
  await expect.poll(() => page.locator('.watch.mini .over-screen').boundingBox()).toEqual(bounds)
  await button(page, 'Return to channel').click()
  await expect(button(page, 'Swap pictures')).toHaveAttribute('aria-pressed', 'true')
  await expect(main(page)).toHaveJSProperty('muted', true)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  expect(await sources()).toEqual(original)
  expect(await reads(page)).toEqual(['twitchdev'])
  await page.evaluate(() => Reflect.get(window, 'testMeter')?.close())
})

test('leaving during a break stops the commercial before its sound could return', async ({ page }) => {
  await page.addInitScript(() => {
    const muted = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted')!
    Object.defineProperty(HTMLMediaElement.prototype, 'muted', { ...muted, set(this: HTMLMediaElement, value: boolean) {
      if (!value && this.muted && !this.paused && this.matches('.main-video')) Reflect.set(window, 'commercialHeard', true)
      muted.set!.call(this, value)
    } })
  })
  await play(page)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(main(page)).toHaveJSProperty('muted', true)
  await expect(main(page)).toHaveJSProperty('paused', false)
  await page.evaluate(() => Reflect.deleteProperty(window, 'commercialHeard'))
  await page.getByRole('link', { name: 'Tally home' }).click()
  await expect(main(page)).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'commercialHeard'))).toBeUndefined()
})

test('a slow first preview keeps its single lookup and hands over both picture and audio when ready', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'previewDelay', 2200))
  await play(page)
  const original = await main(page).elementHandle()
  await page.getByLabel('Volume', { exact: true }).fill('0.53')
  await soundHeld(page)
  await expect(picture(page)).toBeVisible({ timeout: 4800 })
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(picture(page)).toHaveJSProperty('volume', 0.53)
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect(await reads(page)).toEqual(['twitchdev'])
  expect(await original!.evaluate((v: HTMLVideoElement) => v.isConnected && !v.paused)).toBe(true)
  const [red, blue] = await clocks(page)
  expect(Math.abs(red! - blue!)).toBeLessThan(inStep)
})

test('a transient preview playlist failure preserves the same large picture and audio', async ({ page }) => {
  await play(page)
  await page.getByLabel('Volume', { exact: true }).fill('0.42')
  await expect(picture(page)).toHaveJSProperty('muted', false)
  const visible = await picture(page).elementHandle()
  await page.evaluate(() => Reflect.set(window, 'failOnePreviewRead', true))
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'failOnePreviewRead'))).toBe(false)
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'recoveredPreviewRead'))).toBe(true)
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  expect(await visible!.evaluate((v: HTMLVideoElement) => v.isConnected && !v.paused && !v.muted && v.volume === 0.42)).toBe(true)
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a timed-out cold preview restores sound without saving an automatic mute', async ({ page }) => {
  await play(page, { pending: true })
  await page.getByLabel('Volume', { exact: true }).fill('0.62')
  await soundHeld(page)
  await expect(main(page)).toHaveJSProperty('muted', false, { timeout: 2600 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback', { timeout: 4500 })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'previewCancelled'))).toBe(true)
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect(main(page)).toHaveJSProperty('paused', false)
  expect(await reads(page)).toEqual(['twitchdev'])
  expect((await sample(page))[0]!.volume).toBeCloseTo(0.62, 4)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tally.prefs') || '{}').muted)).not.toBe(true)
})

test('a moving mid-roll plays the blue 880 Hz programme and returns to the red 440 Hz source', async ({ page, browserName }) => {
  await play(page, { start: 14, end: 20 })
  const original = await main(page).elementHandle()
  const measure = await startMeter(page, browserName)
  await page.getByLabel('Volume', { exact: true }).fill('0.65')
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  // Tally asks two and a half seconds before the break, never earlier.
  expect(await page.evaluate(() => Reflect.get(window, 'lookedUpAt'))).toBeGreaterThan(11)
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  // Sample alignment before routing an element through Web Audio, which has its own output clock.
  const [red, blue] = await clocks(page)
  expect(Math.abs(blue! - red!)).toBeLessThan(inStep)
  const live = await measure(picture(page), 'blue', 0.65)
  await advanced(page)
  await page.getByRole('checkbox', { name: 'Video Stats' }).click()
  const stats = page.getByRole('region', { name: 'Video Stats' })
  await expect(stats).toContainText('Live video and audio')
  await expect(stats).toContainText('Switch time')
  await expect(stats).toContainText('Clock difference')
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 10_000 })
  await expect(page.locator('.break-preview')).toBeHidden()
  const back = await measure(main(page), 'red', 0.65)
  expect(await original!.evaluate(node => node.isConnected && (node as HTMLVideoElement).currentTime >= 20)).toBe(true)
  expect(await reads(page)).toEqual(['twitchdev'])
  const metrics = await page.evaluate(() => Reflect.get(window, 'clockStats'))
  console.log('Synthetic handoff', { live, back, red, blue, metrics })
  expect(metrics.wait).toBe(0)
  expect(metrics.presented).toBeGreaterThan(30)
  expect(metrics.longestGap).toBeLessThan(1000)
  await page.evaluate(() => Reflect.get(window, 'testMeter')?.close())
})

test('sound follows the large picture through two breaks and a change of source', async ({ page, browserName }) => {
  test.setTimeout(38_000)
  await play(page, { start: 12, end: 16, again: [26, 32], recording: 'refused' })
  const measure = await startMeter(page, browserName)
  const volume = page.getByLabel('Volume', { exact: true })
  await volume.fill('0.45')
  await expect(picture(page)).toBeVisible({ timeout: 7000 })
  await measure(picture(page), 'blue', 0.45)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 10_000 })
  await measure(main(page), 'red', 0.45)
  await page.evaluate(() => Reflect.set(window, 'recordingStatus', 0))
  await expect(picture(page)).toBeVisible({ timeout: 12_000 })
  await measure(picture(page), 'blue', 0.45)
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect(await reads(page)).toEqual(['twitchdev'])
  await page.evaluate(() => Reflect.get(window, 'testMeter')?.close())
})

test('a small clock offset is aligned before switching and a pause releases the second decoder', async ({ page }) => {
  await play(page, { skew: -1.2 })
  await expect(picture(page)).toBeVisible({ timeout: 3700 })
  const [a, b] = await sample(page)
  expect(Math.abs(b!.time - 1.2 - a!.time)).toBeLessThan(inStep)
  await page.locator('.player').hover()
  await button(page, 'Pause').click()
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect(main(page)).toHaveJSProperty('paused', true)
  await expect(status(page)).toHaveCount(0)
  const previous = (await sample(page))[0]!.time
  await advanced(page)
  await page.getByLabel('Live during breaks').uncheck()
  await page.keyboard.press('Escape')
  expect((await sample(page))[0]!.time).toBeCloseTo(previous, 2)
  expect(await reads(page)).toHaveLength(1)
})

test('timestamps first seen in a later window are sufficient to align a live picture', async ({ page }) => {
  // The entire break is in the initial, undated buffer. Waiting for a newly loaded
  // fragment would miss it even when the next playlist dates that same media.
  await play(page, { start: 12, end: 16, lateClock: true })
  await expect(picture(page)).toBeVisible({ timeout: 7800 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  // When the stream breaks off now, the large picture is the one that stays.
  await main(page).evaluate(video => { video.dispatchEvent(new Event('error')) })
  const still = page.locator('.player .handoff-frame')
  await expect(still).toBeVisible()
  const [red, , blue] = await still.evaluate((canvas: HTMLCanvasElement) => Array.from(canvas.getContext('2d')!.getImageData(4, 4, 1, 1).data))
  expect(blue).toBeGreaterThan(red!)
})

test('a break that is only listed at its start keeps one preview and its audio, and the programme returns in a hidden tab too', async ({ page }) => {
  await play(page, { end: 20, omitMarker: [1, 2, 3, 4, 5, 6, 7, 8] })
  const original = await main(page).elementHandle()
  await expect(picture(page)).toBeVisible()
  const first = await picture(page).elementHandle()
  await page.getByLabel('Volume', { exact: true }).fill('0.4')
  await background(page, true)
  await expect.poll(() => position(page), { timeout: 12_000 }).toBeGreaterThan(18.25)
  expect(await reads(page)).toEqual(['twitchdev'])
  expect(await first!.evaluate(v => v.isConnected && v.getAttribute('data-size') === 'large')).toBe(true)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(main(page)).toHaveJSProperty('muted', true)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 7500 })
  await expect(page.locator('.break-preview')).toBeHidden()
  expect((await sample(page))[0]!.volume).toBeCloseTo(0.4, 5)
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect(await original!.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
})

const stalledReturn = async (page: Page, nextLive?: Promise<void>) => {
  const resume = Promise.withResolvers<void>()
  page.once('close', () => resume.resolve())
  await play(page, { end: 16, resumePrimary: resume.promise, nextLive })
  await expect(picture(page)).toBeVisible()
  await page.getByLabel('Volume', { exact: true }).fill('0.4')
  // Headless runtimes can advertise PiP yet reject even a plain video with NotSupportedError.
  // Require the real button and a working window in the Chromium gate in all cases.
  let pip = true
  if (test.info().project.use.browserName === 'chromium') {
    await button(page, 'Picture in picture').click()
    await expect.poll(() => page.evaluate(() => {
      const el = document.pictureInPictureElement as HTMLElement | null
      return el?.className === 'pip-mirror' ? el.dataset.source : ''
    })).toBe('preview')
  } else {
    pip = await picture(page).evaluate(async (video: HTMLVideoElement) => {
      if (!document.pictureInPictureEnabled) return false
      try {
        await video.requestPictureInPicture()
        return true
      } catch (error) {
        if (error instanceof DOMException && error.name === 'NotSupportedError') return false
        throw error
      }
    })
  }
  await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.currentTime > 15.8 && v.readyState < 3),
    { timeout: 8500, intervals: [100] }).toBe(true)
  return { pip, resume: resume.resolve }
}

test('a refill between two live fragments preserves the first confirmation and restores PiP on the second', async ({ page }) => {
  const next = Promise.withResolvers<void>()
  page.once('close', () => next.resolve())
  const { pip, resume } = await stalledReturn(page, next.promise)
  const original = await main(page).elementHandle()
  // So long that a timer from the start of the stall, which gives up after four seconds, would end it before the second fragment.
  await expect.poll(async () => {
    const [original, preview] = await sample(page)
    return preview!.time - original!.time
  }, { timeout: 3500, intervals: [100] }).toBeGreaterThan(2.2)
  await main(page).evaluate(node => node.addEventListener('playing', () => {
    document.querySelector('video.break-preview')?.dispatchEvent(new Event('timeupdate'))
  }, { once: true }))
  resume()
  await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.currentTime > 17.8 && v.readyState < 3),
    { timeout: 6000, intervals: [80] }).toBe(true)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  if (pip) expect(await page.evaluate(() => {
    const el = document.pictureInPictureElement as HTMLElement | null
    return el?.className === 'pip-mirror' ? el.dataset.source : el?.className
  })).toBe(test.info().project.use.browserName === 'chromium' ? 'preview' : 'break-preview')
  // Keep the first live fragment exhausted through a preview clock update.
  const before = (await sample(page))[1]!.time
  await expect.poll(async () => (await sample(page))[1]?.time, { timeout: 1200, intervals: [80] }).toBeGreaterThan(before + 0.28)
  next.resolve()
  await expect.poll(() => position(page), { timeout: 3500, intervals: [80] }).toBeGreaterThan(18.35)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 1000 })
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect(await original!.evaluate(node => node.isConnected)).toBe(true)
  if (pip) {
    await expect.poll(() => page.evaluate(() => {
      const el = document.pictureInPictureElement as HTMLElement | null
      return el?.className === 'pip-mirror' ? el.dataset.source : el?.className
    })).toBe(test.info().project.use.browserName === 'chromium' ? 'main' : 'main-video')
    await page.evaluate(() => document.exitPictureInPicture())
  }
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a sustained primary stall still releases the preview at the confirmation deadline', async ({ page }) => {
  const { pip, resume } = await stalledReturn(page)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback', { timeout: 5200 })
  await expect(page.locator('.break-preview')).toBeHidden()
  resume()
  await expect.poll(() => position(page)).toBeGreaterThan(16.5)
  if (pip) await page.evaluate(() => document.exitPictureInPicture())
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a small seek in the same break preserves a manual swap without another lookup', async ({ page }) => {
  await play(page)
  await expect(picture(page)).toBeVisible()
  const first = await picture(page).elementHandle()
  await button(page, 'Swap pictures').click()
  const inset = page.locator('.break-preview[data-size="small"]')
  await expect(inset).toBeVisible()
  await main(page).evaluate(v => { (v as HTMLVideoElement).currentTime += 0.1 })
  await expect.poll(() => position(page)).toBeGreaterThan(12)
  expect(await reads(page)).toEqual(['twitchdev'])
  expect(await first!.evaluate(v => v.isConnected && v.getAttribute('data-size') === 'small')).toBe(true)
  await expect(inset).toHaveJSProperty('muted', true)
  await expect(main(page)).toHaveJSProperty('muted', false)
})

test('short runs of live labels and missing markers keep the same preview and sound', async ({ page }) => {
  await play(page, { end: 18, liveParts: [12, 14], omitMarker: [1, 2] })
  await expect(picture(page)).toBeVisible()
  const preview = await picture(page).elementHandle()
  await page.getByLabel('Volume', { exact: true }).fill('0.45')
  await expect.poll(() => position(page), { timeout: 16500 }).toBeGreaterThan(16.5)
  expect(await reads(page)).toEqual(['twitchdev'])
  expect(await preview!.evaluate(node => node.isConnected && node.getAttribute('data-size') === 'large')).toBe(true)
  const [primary, live] = await sample(page)
  expect(primary!.muted).toBe(true)
  expect(live!.muted).toBe(false)
  expect(live!.volume).toBeCloseTo(0.45, 4)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 7500 })
  expect(await reads(page)).toHaveLength(1)
  await expect(main(page)).toHaveJSProperty('muted', false)
})

test('a manual swap survives three live labels before the next break segment is listed', async ({ page }) => {
  await play(page, { end: 24, liveParts: [12, 14, 16], lateTail: true })
  await expect(picture(page)).toBeVisible()
  const preview = await picture(page).elementHandle()
  await button(page, 'Swap pictures').click()
  await expect.poll(() => position(page), { timeout: 15_000 }).toBeGreaterThan(19)
  expect(await reads(page)).toHaveLength(1)
  expect(await preview!.evaluate(node => node.isConnected && node.getAttribute('data-size') === 'small')).toBe(true)
  await expect(main(page)).toHaveJSProperty('muted', false)
  await expect(page.locator('.break-preview')).toHaveJSProperty('muted', true)
})

test('the next all-live playlist releases the preview even before the advertised break end', async ({ page }) => {
  await play(page, { end: 24, liveParts: [12, 14, 16, 18, 20, 22], lateTail: true })
  await expect(picture(page)).toBeVisible()
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 9500 })
  const returned = await position(page)
  expect(returned).toBeGreaterThanOrEqual(14)
  expect(returned).toBeLessThan(18)
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect(main(page)).toHaveJSProperty('paused', false)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a failed live picture stays on the primary through another spot in the same break', async ({ page }) => {
  await play(page, { end: 24, liveParts: [12, 14], omitMarker: [1, 2] })
  await expect(picture(page)).toBeVisible()
  await picture(page).evaluate(video => video.dispatchEvent(new Event('error')))
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  await expect.poll(() => position(page), { timeout: 10500 }).toBeGreaterThan(17)
  expect(await reads(page)).toHaveLength(1)
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect(main(page)).toHaveJSProperty('muted', false)
})

test('a moving live target keeps an aligned preview but an intentional rewind releases it', async ({ page }) => {
  await play(page, { windowSegments: 13, end: 30, shiftLiveTarget: true })
  await expect(picture(page)).toBeVisible()
  const preview = await picture(page).elementHandle()
  const delay = () => page.getByLabel('Playback position').evaluate((bar: HTMLInputElement) =>
    Number(bar.max) - document.querySelector<HTMLVideoElement>('.main-video')!.currentTime)
  await expect.poll(delay, { intervals: [80], timeout: 8500 }).toBeGreaterThan(6)
  await expect.poll(delay, { intervals: [100] }).toBeLessThan(5.5)
  expect(await preview!.evaluate(node => node.isConnected && node.getAttribute('data-size') === 'large')).toBe(true)
  expect(await reads(page)).toHaveLength(1)
  await page.locator('.player').hover({ position: { x: 10, y: 68 } })
  await button(page, 'Rewind up to 10 seconds').click()
  await expect(page.locator('.break-preview')).toBeHidden({ timeout: 1500 })
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect(await reads(page)).toHaveLength(1)
})

test('one live segment cannot retry a refused preview but a later break can', async ({ page }) => {
  await play(page, { failure: 403, liveParts: [12, 16, 18] })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  await expect.poll(() => position(page), { timeout: 8000 }).toBeGreaterThan(15)
  expect(await reads(page)).toEqual(['twitchdev'])
  await expect.poll(() => reads(page), { timeout: 8500 }).toEqual(['twitchdev', 'twitchdev'])
  await expect(main(page)).toHaveJSProperty('paused', false)
})

test('a long unmarked stretch falls back once and ignores the same break when the range reappears', async ({ page }) => {
  await play(page, { omitMarker: [1, 2, 3, 4], firstEnd: 14 })
  await expect(picture(page)).toBeVisible()
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback', { timeout: 9000 })
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect.poll(() => position(page), { timeout: 8500 }).toBeGreaterThan(21)
  await expect(main(page)).toHaveJSProperty('paused', false)
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('turning on captions during a break restores the original without losing the caption choice', async ({ page }) => {
  await play(page)
  await expect(picture(page)).toBeVisible()
  await main(page).evaluate((video: HTMLVideoElement) => { video.addTextTrack('captions', 'English', 'en').mode = 'showing' })
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect(status(page)).toHaveCount(0)
  expect(await main(page).evaluate((v: HTMLVideoElement) => Array.from(v.textTracks).some(t => t.mode === 'showing'))).toBe(true)
})

test('the first audio language is preserved when a second feed cannot confirm the same track', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'clockChoices', true))
  await play(page)
  await button(page, 'Player settings').click()
  const language = page.getByRole('combobox', { name: 'Audio track' })
  await expect(language).toHaveValue('0')
  const position = (await sample(page))[0]!.time
  await expect.poll(async () => (await sample(page))[0]!.time).toBeGreaterThan(position + 1)
  await expect(language).toHaveValue('0')
  expect(await reads(page)).toEqual([])
  await expect(page.locator('.break-preview')).toBeHidden()
})

test('a second permitted low variant can recover when the first carries another break', async ({ page }) => {
  await play(page, { rejectFirst: true })
  await expect(picture(page)).toBeVisible({ timeout: 4300 })
  await expect(main(page)).toHaveJSProperty('muted', true)
  const variants = await page.evaluate(() => (Reflect.get(window, 'clockReads') as string[][])
    .map(r => r[2]).filter(p => p?.startsWith('/preview/')))
  expect([...new Set(variants)]).toEqual(['/preview/medium.m3u8', '/preview/low.m3u8'])
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a 30 second preview refreshes at the actual two second cadence before the first buffer expires', async ({ page }) => {
  await play(page, { windowSegments: 15, end: 32, skew: -1.1 })
  await expect(picture(page)).toBeVisible()
  const updates = () => page.evaluate(() => (Reflect.get(window, 'clockReads') as string[][])
    .filter(r => r[2]?.startsWith('/preview/')).length)
  await expect.poll(updates, { timeout: 4200 }).toBeGreaterThan(1)
  await expect(picture(page)).toBeVisible()
  expect(await updates()).toBeLessThanOrEqual(3)
})

for (const refresh of ['normal', 'late'] as const) {
  test('the second preview refresh keeps a short aligned buffer playing through the break' + (refresh === 'late' ? ' when late' : ''),
    async ({ page }) => {
      // Ask for catch-up at the handoff. By the time the test driver sees
      // the picture there may already be too little buffered video to accelerate.
      await page.addInitScript(() => {
        const observer = new MutationObserver(() => {
          const live = document.querySelector<HTMLVideoElement>('video.break-preview[data-size=large]')
          if (!live) return
          observer.disconnect()
          const boosted = () => Math.abs(live.playbackRate - 1.05) < 0.00001
          const normal = () => Math.abs(live.playbackRate - 1) < 0.00001
          const ahead = () => live.buffered.length ? live.buffered.end(live.buffered.length - 1) - live.currentTime : 0
          let waitStart: number | null = null
          const stats = {
            start: live.currentTime,
            accelerated: boosted(),
            eased: false,
            waited: false,
            waitMs: 0,
            rateAtWait: null as number | null,
            aheadAtWait: null as number | null,
            rateAtLateRefresh: undefined as number | undefined,
          }
          const finishWait = () => {
            if (waitStart === null) return
            stats.waitMs += performance.now() - waitStart
            waitStart = null
          }
          Reflect.set(window, 'previewStats', stats)
          Reflect.set(window, 'readPreviewStats', () => ({
            ...stats,
            waitMs: stats.waitMs + (waitStart === null ? 0 : performance.now() - waitStart),
          }))
          live.addEventListener('waiting', () => {
            stats.waited = true
            if (stats.rateAtWait === null) {
              stats.rateAtWait = live.playbackRate
              stats.aheadAtWait = ahead()
            }
            if (waitStart === null) waitStart = performance.now()
          })
          live.addEventListener('playing', finishWait)
          live.addEventListener('ratechange', () => {
            if (boosted()) stats.accelerated = true
            else if (stats.accelerated && normal()) stats.eased = true
          })
          document.querySelector<HTMLVideoElement>('video.main-video')!.playbackRate = 1.05
        })
        observer.observe(document, { subtree: true, attributes: true, attributeFilter: ['data-size'] })
      })
      await play(page, { windowSegments: 13, end: 32, skew: -3.2, refresh })
      await expect(picture(page)).toBeVisible()
      const live = await picture(page).elementHandle()
      await expect.poll(() => position(page), { timeout: 9500 }).toBeGreaterThan(26)
      await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing', { timeout: 1000 })
      const stats = await page.evaluate(() => (Reflect.get(window, 'readPreviewStats') as () => {
        start: number
        accelerated: boolean
        eased: boolean
        waited: boolean
        waitMs: number
        rateAtWait: number | null
        aheadAtWait: number | null
        rateAtLateRefresh?: number
      })())
      if (refresh === 'normal') {
        expect(stats).toMatchObject({ accelerated: true, eased: true, waited: false })
      } else {
        expect(stats).toMatchObject({ accelerated: true, eased: true, rateAtLateRefresh: 1 })
        expect(stats.waitMs, JSON.stringify(stats)).toBeLessThan(500)
      }
      expect(await live!.evaluate(v => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(stats.start + 5)
      const [primary, preview] = await sample(page)
      expect(Math.abs(preview!.time - 3.2 - primary!.time)).toBeLessThan(inStep)
      expect(await reads(page)).toEqual(['twitchdev'])
    })
}

test('a pre-roll can prepare the simultaneous stream before the first frame and resolve only once', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'delayFirstPart', true))
  await play(page)
  await expect(picture(page)).toBeVisible({ timeout: 4200 })
  expect(await page.evaluate(() => Reflect.get(window, 'earlyCheck'))).toBe(true)
  expect(await reads(page)).toEqual(['twitchdev'])
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
})

test('a pre-roll hands sound and picture to the matching clock and restores the latest volume', async ({ page }) => {
  await play(page)
  const saved = await main(page).elementHandle()
  await expect(picture(page)).toBeVisible({ timeout: 3900 })
  await page.getByLabel('Volume', { exact: true }).fill('0.37')
  await expect(picture(page)).toHaveJSProperty('muted', false, { timeout: 1600 })
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect((await sample(page))[1]!.volume).toBeCloseTo(0.37, 3)
  const first = await sample(page)
  expect(first).toHaveLength(2)
  expect(Math.abs(first[1]!.time - first[0]!.time)).toBeLessThan(inStep)
  await expect.poll(async () => {
    const moving = await sample(page)
    return moving.length === 2 && moving.every((item, i) =>
      item.frames > first[i]!.frames + 6 && item.time > first[i]!.time + 0.45 && !item.paused)
  }).toBe(true)
  await button(page, 'Swap pictures').click()
  await expect(main(page)).toHaveJSProperty('muted', false)
  await advanced(page)
  await page.getByRole('checkbox', { name: 'Video Stats' }).click()
  await expect(page.getByRole('region', { name: 'Video Stats' })).toContainText('Original with live inset')
  await button(page, 'Close video stats').click()
  await button(page, 'Swap pictures').click()
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await button(page, 'Mute').click()
  await expect(picture(page)).toHaveJSProperty('muted', true)
  await button(page, 'Unmute').click()
  const toggle = await advanced(page)
  await expect(toggle).toBeChecked()
  await toggle.uncheck()
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect((await sample(page))[0]!.volume).toBeCloseTo(0.37, 3)
  expect(await saved!.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a disabled preview never requests the future break and leaves playback uninterrupted', async ({ page }) => {
  // Off from the start, since Tally asks two and a half seconds before the break, and a slow machine takes longer to switch it off.
  await choose(page, { chat: { liveDuringBreaks: false } })
  await play(page, { start: 14 })
  await page.locator('.player').press('i')
  await expect(page.locator('.watch.mini')).toBeVisible()
  await expect.poll(async () => (await sample(page))[0]!.time, { timeout: 8000 }).toBeGreaterThan(15)
  expect(await reads(page)).toEqual([])
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect(main(page)).toHaveJSProperty('paused', false)
  const metrics = await page.evaluate(() => Reflect.get(window, 'clockStats'))
  console.log('Original only', metrics)
  expect(metrics.wait).toBe(0)
})

test('a manual quality change during a break survives a failed picture without an extra lookup', async ({ page }) => {
  await play(page)
  await expect(picture(page)).toBeVisible()
  await button(page, 'Player settings').click()
  const quality = page.getByRole('combobox', { name: 'Quality' })
  await quality.selectOption('0')
  await expect(quality).toHaveValue('0')
  await page.keyboard.press('Escape')
  await expect(picture(page)).toBeVisible()
  await picture(page).evaluate(video => video.dispatchEvent(new Event('error')))
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  await expect(main(page)).toHaveJSProperty('paused', false)
  await page.locator('.player').hover()
  await button(page, 'Player settings').click()
  await expect(quality).toHaveValue('0')
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('the server cooldown survives disabling and re-enabling the feature', async ({ page }) => {
  await play(page, { failure: 429 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  const toggle = await advanced(page)
  await toggle.uncheck()
  await expect(status(page)).toHaveCount(0)
  await toggle.check()
  const time = (await sample(page))[0]!.time
  await expect.poll(async () => (await sample(page))[0]!.time).toBeGreaterThan(time + 2)
  expect(await reads(page)).toEqual(['twitchdev'])
  const playlistCalls = await page.evaluate(() => (Reflect.get(window, 'clockReads') as string[][])
    .filter(r => r[2]?.startsWith('/preview/')).length)
  expect(playlistCalls).toBe(1)
})

test('turning off a pending preview cancels the outstanding lookup before any handoff', async ({ page }) => {
  await play(page, { pending: true })
  await expect.poll(() => reads(page)).toHaveLength(1)
  const toggle = await advanced(page)
  await toggle.uncheck()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'previewCancelled'))).toBe(true)
  await expect(status(page)).toHaveCount(0)
  await expect(page.locator('.break-preview')).toBeHidden()
  const first = (await sample(page))[0]!
  await expect.poll(async () => (await sample(page))[0]!.frames).toBeGreaterThan(first.frames + 4)
  expect(await reads(page)).toHaveLength(1)
})

for (const [reason, scenario] of [
  ['an unrelated clock', { skew: 40 }],
  ['no broadcast clock', { missingClock: true }],
  ['another active break', { anotherBreak: true }],
  ['a rate limit', { failure: 429 }],
  ['a declined media request', { failure: 403 }],
] as const) {
  test(reason + ' leaves the original picture and sound alone', async ({ page }) => {
    await play(page, scenario)
    await expect.poll(() => reads(page)).toEqual(['twitchdev'])
    await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback', { timeout: 4300 })
    await expect(page.locator('.break-preview')).toBeHidden()
    const original = (await sample(page))[0]!
    await expect.poll(async () => (await sample(page))[0]!.frames).toBeGreaterThan(original.frames + 8)
    expect((await sample(page))[0]!.muted).toBe(original.muted)
    expect(await reads(page)).toHaveLength(1)
  })
}
