import { expect, test, type Page } from '@playwright/test'
import { button, main, picture, play, status } from './continuity'
import { choose, serve } from './fixture'

/**
 * Safari on an iPhone, as WebKit's source and an iPhone 17 (iOS 26.5) have it: no MediaSource but a ManagedMediaSource, and no
 * full screen but the phone's own player around one video, which nothing else of the page gets into.
 */
const iphone = (page: Page, player = true) => page.addInitScript(player => {
  Object.defineProperties(Navigator.prototype, { vendor: { get: () => 'Apple Computer, Inc.' }, maxTouchPoints: { get: () => 5 } })
  class ManagedMediaSource extends MediaSource { streaming = true }
  const managed = new Set<string>()
  const create = URL.createObjectURL.bind(URL)
  URL.createObjectURL = source => {
    const url = create(source)
    if (source instanceof ManagedMediaSource) managed.add(url)
    return url
  }
  const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')!
  Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...src, set(this: HTMLMediaElement, url: string) {
    // It never opens, and there is no error either.
    if (this.disableRemotePlayback || !managed.has(url)) src.set!.call(this, url)
  } })
  Object.assign(window, { ManagedMediaSource })
  Reflect.deleteProperty(window, 'MediaSource')

  for (const target of [Document.prototype, Element.prototype]) {
    for (const name of Object.keys(target)) if (/full-?screen/i.test(name)) Reflect.deleteProperty(target, name)
  }
  // Pauses are told apart by their time. Here it is the test's, so that nothing depends on the speed of the machine.
  let now = 0
  Reflect.set(window, 'later', (milliseconds: number) => { now += milliseconds })
  const stamp = (event: Event) => Object.defineProperty(event, 'timeStamp', { value: now })
  let pauses = 0
  addEventListener('pause', event => {
    stamp(event)
    Reflect.set(window, 'pauses', ++pauses)
  }, true)
  if (!player) return
  let shown: HTMLVideoElement | undefined
  const show = (video?: HTMLVideoElement) => { shown = video }
  for (const type of ['enterpictureinpicture', 'leavepictureinpicture']) {
    addEventListener(type, event => event.target!.dispatchEvent(new Event('webkitpresentationmodechanged')), true)
  }
  Object.defineProperties(HTMLVideoElement.prototype, {
    webkitSupportsFullscreen: { get(this: HTMLVideoElement) { return this.readyState > 0 } },
    webkitPresentationMode: { get(this: HTMLVideoElement) {
      return this === document.pictureInPictureElement ? 'picture-in-picture' : this === shown ? 'fullscreen' : 'inline'
    } },
    webkitDisplayingFullscreen: { get(this: HTMLVideoElement) { return this === shown || this === document.pictureInPictureElement } },
    webkitEnterFullscreen: { value(this: HTMLVideoElement) {
      if (!this.readyState || !navigator.userActivation.isActive) throw new DOMException('Not now', 'InvalidStateError')
      show(this)
      this.dispatchEvent(new Event('webkitbeginfullscreen'))
    } },
  })
  const close = () => {
    const video = shown!
    show()
    video.dispatchEvent(stamp(new Event('webkitendfullscreen')))
    return !video.paused
  }
  Reflect.set(HTMLVideoElement.prototype, 'webkitExitFullscreen', () => shown ? close() : document.exitPictureInPicture())
  Reflect.set(window, 'closePlayer', close)
}, player)

const pauses = (page: Page) => page.evaluate(() => Reflect.get(window, 'pauses') as number ?? 0)
/** The phone's player closes, so many milliseconds after what happened last. Tells whether the video plays on. */
const closed = (page: Page, after = 0) => page.evaluate(after => {
  Reflect.get(window, 'later')(after)
  return Reflect.get(window, 'closePlayer')() as boolean
}, after)
/** The same for something that pauses the video. */
const paused = (page: Page, after: number) => main(page).evaluate(async (video: HTMLVideoElement, after) => {
  Reflect.get(window, 'later')(after)
  const heard = new Promise(done => video.addEventListener('pause', done, { once: true }))
  video.pause()
  await heard
  return !video.paused
}, after)
const filled = (page: Page) => expect(main(page)).toHaveJSProperty('webkitDisplayingFullscreen', true)
const seconds = (page: Page) => main(page).evaluate((v: HTMLVideoElement) => v.currentTime)
const watch = async (page: Page, path: string, flags = {}) => {
  await serve(page, 'dist')
  await page.addInitScript(flags => Object.assign(window, { mediaPage: true, channelPage: true }, flags), flags)
  await page.goto('/#/' + path)
  await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(4)
}

test('an iPhone plays a long clip and jumps in it', async ({ page }) => {
  await iphone(page)
  await watch(page, 'clip/Demo', { largeFile: true })
  for (const at of [59, 3]) {
    await page.getByLabel('Playback position').fill(String(at))
    await expect.poll(() => seconds(page)).toBeGreaterThan(at)
    expect(await seconds(page)).toBeLessThan(at + 6)
  }
})

test('an iPhone has its own full screen for the video, while chat and the light stay with the page', async ({ page }) => {
  await iphone(page)
  await choose(page, { ambient: { enabled: true } })
  await watch(page, 'live/twitchdev')
  const light = page.locator('.ambient-layer[data-lit]')
  await expect(light).toHaveCount(1)
  await button(page, 'Fullscreen').click()
  await filled(page)
  await expect(light).toHaveCount(0)
  await expect(page.locator('.watch > aside.chat')).toBeVisible()
  await closed(page)
  await expect(light).toHaveCount(1)
  await page.keyboard.press('f')
  await filled(page)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
})

test('an iPhone stays in full screen for the next channel, and leaves it for one that is offline', async ({ page }) => {
  await iphone(page)
  await watch(page, 'live/twitchdev')
  await button(page, 'Fullscreen').click()
  await filled(page)
  await page.evaluate(() => { location.hash = '#/live/lake' })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev', 'lake'])
  await expect(main(page)).toHaveJSProperty('paused', false)
  await filled(page)
  await page.evaluate(() => {
    Reflect.set(window, 'playlistStatus', 404)
    location.hash = '#/live/studio'
  })
  await expect(page.getByText('Channel is offline').filter({ visible: true })).toBeVisible()
  await expect(main(page)).toHaveJSProperty('webkitDisplayingFullscreen', false)
})

for (const [refused, flags] of [['lookup', { forbidden: true }], ['playlist', { recordingStatus: 403 }]] as const) {
  test('an iPhone stays in full screen for a recording that needs the viewer’s access after a refused ' + refused, async ({ page }) => {
    await iphone(page)
    await page.addInitScript(() => localStorage.setItem('tally.reconnect', '1'))
    await watch(page, 'live/twitchdev', { fixtureReturning: true, recordingAllowed: true })
    await button(page, 'Fullscreen').click()
    await filled(page)
    await page.evaluate(flags => {
      Object.assign(window, flags)
      location.hash = '#/video/2963177239'
    }, flags)
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'recordingChecks')?.length)).toBe(1)
    await expect(main(page)).toHaveJSProperty('paused', false)
    await filled(page)
  })
}

test('Safari’s picture in picture waits for a stream that breaks off', async ({ page }) => {
  await iphone(page)
  await watch(page, 'live/twitchdev')
  await main(page).evaluate((v: HTMLVideoElement) => v.requestPictureInPicture())
  await page.evaluate(() => {
    Reflect.set(window, 'playlistStatus', 404)
    location.hash = '#/live/studio'
  })
  await expect(page.getByText('Channel is offline').filter({ visible: true })).toBeVisible()
  // It would leave with a delay.
  await page.waitForTimeout(500)
  expect(await main(page).evaluate(v => v === document.pictureInPictureElement)).toBe(true)
})

test('a stream plays on once the full screen of an iPhone is closed', async ({ page }) => {
  await iphone(page)
  await watch(page, 'live/twitchdev')
  await button(page, 'Fullscreen').click()
  await filled(page)
  // The phone pauses it right before the end and once more after that. The next pause is the viewer's.
  expect(await paused(page, 1000)).toBe(false)
  expect(await closed(page, 20)).toBe(true)
  expect(await paused(page, 600)).toBe(true)
  expect(await paused(page, 600)).toBe(false)
})

test('an iPhone has a button for the sound, but no slider, which would change nothing', async ({ page }) => {
  await iphone(page)
  await watch(page, 'live/twitchdev')
  await expect(page.getByRole('button', { name: /^(Un)?mute$/i })).toBeVisible()
  await expect(page.getByRole('slider', { name: 'Volume' })).toHaveCount(0)
})

test('a device with hardware volume keeps its level and mute through arrow keys and the wheel', async ({ page }) => {
  await iphone(page)
  await choose(page, { volume: 0.4, muted: true })
  await watch(page, 'live/twitchdev')
  const speaker = button(page, 'Unmute')
  await expect(speaker).toBeVisible()
  const inputs = await page.locator('.player').evaluate(root => {
    const key = (key: string) => root.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    const wheel = root.querySelector('.volume-control')!
    return [
      key('ArrowDown'), key('ArrowUp'),
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true, bubbles: true })),
    ]
  })
  expect(inputs).toEqual([true, true, true])
  await expect(page.locator('.volume-hint')).toHaveCount(0)
  await expect(main(page)).toHaveJSProperty('muted', true)
  await speaker.click()
  await expect(main(page)).toHaveJSProperty('muted', false)
  await expect(main(page)).toHaveJSProperty('volume', 0.4)
  await page.keyboard.press('m')
  await expect(main(page)).toHaveJSProperty('muted', true)
})

test('a double click with a mouse opens the full screen of an iPhone without a pause', async ({ page }) => {
  await iphone(page)
  await watch(page, 'live/twitchdev')
  await main(page).dblclick()
  await filled(page)
  expect(await pauses(page)).toBe(0)
})

test('without any full screen there is no button for it, and a click pauses at once', async ({ page }) => {
  await iphone(page, false)
  await watch(page, 'live/twitchdev')
  await expect(button(page, 'Theater mode')).toBeVisible()
  await expect(button(page, 'Fullscreen')).toHaveCount(0)
  await main(page).dblclick()
  await expect.poll(() => pauses(page)).toBe(1)
  await expect(main(page)).toHaveJSProperty('paused', false)
})

test('the full screen of an iPhone keeps the sound of the picture it shows during a break', async ({ page }) => {
  await iphone(page)
  await play(page)
  await expect(picture(page)).toBeVisible()
  await expect(main(page)).toHaveJSProperty('muted', true)
  await page.keyboard.press('f')
  await filled(page)
  await expect(page.locator('.break-preview')).toBeHidden()
  await expect(main(page)).toHaveJSProperty('muted', false)
  await closed(page)
  await expect(picture(page)).toBeVisible()
})

test('Safari’s picture in picture still gets the live picture when a break starts', async ({ page }) => {
  await iphone(page)
  await play(page, { start: 14 })
  await main(page).evaluate((v: HTMLVideoElement) => v.requestPictureInPicture())
  await expect(main(page)).toHaveJSProperty('webkitDisplayingFullscreen', true)
  await expect(button(page, 'Fullscreen')).toBeVisible()
  await expect(picture(page)).toBeVisible({ timeout: 8000 })
})

/** How wide the picture is without the bars beside it, how much of the page is left below the player, and where the chat is. */
const layout = (page: Page) => page.evaluate(() => {
  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
  const video = document.querySelector<HTMLVideoElement>('.main-video')!
  const { width, height, right } = video.getBoundingClientRect()
  return {
    page: [innerWidth, innerHeight],
    picture: Math.round(Math.min(width, height * video.videoWidth / video.videoHeight)),
    below: Math.round(innerHeight - box('.player').bottom),
    beside: box('.watch > aside.chat').left >= right,
  }
})

test.describe('on a phone', () => {
  test.use({ hasTouch: true })
  test('the picture is larger sideways than upright, with the chat beside it', async ({ page }) => {
    await watch(page, 'live/twitchdev')
    // An iPhone 17, 14, 14 Pro Max and SE: upright, sideways, and what the bars of Safari and the notch leave of that.
    // The lowest one is an iPhone 17 with a row of tabs.
    for (const [width, height, picture] of [
      [402, 874, 402], [874, 402, 506], [756, 352, 456], [750, 292, 423],
      [390, 844, 390], [844, 390, 476], [750, 340, 450],
      [430, 932, 430], [932, 430, 564], [808, 360, 508],
      [375, 667, 375], [667, 375, 387], [667, 330, 387],
    ] as const) {
      await page.setViewportSize({ width, height })
      await expect.poll(() => layout(page)).toMatchObject({ page: [width, height], picture, beside: width > height })
      expect((await layout(page)).below).toBeGreaterThanOrEqual(0)
      await expect(button(page, 'Sign in to chat')).toBeInViewport({ ratio: 1 })
    }
    // The strip that FKN keeps for itself at the top takes room too.
    await page.evaluate(() => { document.documentElement.style.cssText = 'margin-top: 80px; --fkn-inset-top: 80px' })
    expect((await layout(page)).below).toBe(0)
  })

  test('a tablet, and a phone with the chat below the picture, keep the channel in view', async ({ page }) => {
    await choose(page, { showChat: false })
    await watch(page, 'live/twitchdev')
    for (const [width, height] of [[1180, 700], [533, 320]] as const) {
      await page.setViewportSize({ width, height })
      await expect.poll(() => layout(page)).toMatchObject({ page: [width, height], below: 82 })
    }
  })
})

test('a small window on a computer keeps the channel in view', async ({ page }) => {
  await page.setViewportSize({ width: 756, height: 352 })
  await watch(page, 'live/twitchdev')
  expect(await layout(page)).toMatchObject({ picture: 384, below: 82, beside: true })
})

/**
 * Safari on an iPhone pauses a video as soon as a script turns its sound on. A press allows that for five seconds, and from then on for each video
 * that is played, loaded, turned up or down, or told for the first time whether it is muted meanwhile (iPhone 17, iOS 26.5, and WebKit's source).
 * Here a press lasts until the test says that it is over.
 */
const quietScripts = (page: Page) => page.addInitScript(() => {
  Object.defineProperty(Navigator.prototype, 'vendor', { get: () => 'Apple Computer, Inc.' })
  for (const type of ['pointerup', 'keydown']) addEventListener(type, () => Reflect.set(window, 'pressed', true), true)
  Object.defineProperty(Navigator.prototype, 'userActivation', { get: () => ({ isActive: !!Reflect.get(window, 'pressed') }) })
  const [allowed, told] = [new WeakSet<HTMLMediaElement>(), new WeakSet<HTMLMediaElement>()]
  const allow = (media: HTMLMediaElement) => { if (navigator.userActivation.isActive) allowed.add(media) }
  const { play, load } = HTMLMediaElement.prototype
  HTMLMediaElement.prototype.play = function () {
    allow(this)
    return this.muted || allowed.has(this) ? play.call(this) : Promise.reject(new DOMException('No press', 'NotAllowedError'))
  }
  HTMLMediaElement.prototype.load = function () { allow(this); load.call(this) }
  const muted = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted')!
  Object.defineProperty(HTMLMediaElement.prototype, 'muted', { ...muted, set(this: HTMLMediaElement, value: boolean) {
    if (value !== this.muted || !told.has(this)) allow(this)
    told.add(this)
    muted.set!.call(this, value)
    if (!value && !this.paused && !allowed.has(this)) this.pause()
  } })
})
const pressOver = (page: Page) => page.evaluate(() => Reflect.set(window, 'pressed', false))

const soundThroughBreak = async (page: Page) => {
  await expect(picture(page)).toBeVisible({ timeout: 8000 })
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 12_000 })
  await expect(main(page)).toHaveJSProperty('muted', false)
  await expect(main(page)).toHaveJSProperty('paused', false)
}

for (const during of [false, true]) {
  test('sound turned on ' + (during ? 'during' : 'before') + ' a break stays on through it and after it on an iPhone', async ({ page }) => {
    await iphone(page)
    await quietScripts(page)
    await choose(page, { muted: true })
    await play(page, { start: 14, end: 20 })
    if (during) await expect(picture(page)).toBeVisible({ timeout: 8000 })
    await page.keyboard.press('m')
    await expect(during ? picture(page) : main(page)).toHaveJSProperty('muted', false)
    await pressOver(page)
    await soundThroughBreak(page)
  })
}

test('the press that opens a channel counts for its breaks too on an iPhone, however long the stream takes to start', async ({ page }) => {
  await iphone(page)
  await quietScripts(page)
  const late = Promise.withResolvers<void>()
  await play(page, { start: 14, end: 20 }, async () => {
    await page.route('**/fixture/clock/primary.m3u8*', async route => {
      await late.promise
      return route.fallback()
    })
    await page.goto('/')
    await page.getByRole('combobox', { name: 'Channel or Twitch link' }).fill('@twitchdev')
    await page.keyboard.press('Enter')
    await expect(main(page)).toBeVisible()
    await pressOver(page)
    late.resolve()
  })
  await expect(main(page)).toHaveJSProperty('muted', false)
  await soundThroughBreak(page)
})

test('on an iPhone a guest hears the next channel too, without touching anything', async ({ page }) => {
  await iphone(page)
  await quietScripts(page)
  await watch(page, 'live/twitchdev')
  await expect(main(page)).toHaveJSProperty('muted', true)
  await button(page, 'Unmute').click()
  await expect(main(page)).toHaveJSProperty('muted', false)
  await pressOver(page)
  await page.evaluate(() => { location.hash = '#/live/studio' })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev', 'studio'])
  await expect(button(page, 'Pause')).toBeAttached()
  await expect(main(page)).toHaveJSProperty('paused', false)
  await expect(main(page)).toHaveJSProperty('muted', false)
})
