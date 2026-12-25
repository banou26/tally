import { expect, test, type Page } from '@playwright/test'
import { play } from './continuity'
import { choose, serve } from './fixture'

/** Lets nobody press anything but the test: each message of Playwright's own WebSocket counts as a press in the page. */
const silentSockets = (page: Page) => page.addInitScript(() => {
  Reflect.set(window, 'WebSocket', class extends EventTarget { readyState = 0; send() {} close() {} })
})

/** Opens the floating chat window as a person does. Playwright's own click looks at the page once more, and every look counts as a press in the
 * window too. So the page itself has to go on from here, and to tell what came of it. */
const openWindow = async (page: Page) => {
  await page.locator('.player').hover()
  const box = (await page.getByRole('button', { name: 'Picture in picture', exact: true }).boundingBox())!
  const told = page.waitForEvent('console', { predicate: message => message.text().startsWith('{'), timeout: 18_000 })
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  return JSON.parse((await told).text())
}

const watch = async (page: Page) => {
  await serve(page, 'dist')
  await silentSockets(page)
  await choose(page, { overScreen: { enabled: true } })
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await page.goto('/#/live/lake')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
}

test('the next channel is heard in a floating window that nobody has pressed', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Document Picture-in-Picture needs desktop Chromium')
  await watch(page)
  await page.evaluate(() => {
    const video = document.querySelector<HTMLVideoElement>('.main-video')!
    const pip = Reflect.get(window, 'documentPictureInPicture') as EventTarget
    pip.addEventListener('enter', () => setTimeout(() => {
      video.addEventListener('playing', () => console.log(JSON.stringify({
        inWindow: video.ownerDocument !== document, pressed: video.ownerDocument.defaultView!.navigator.userActivation.hasBeenActive, muted: video.muted,
      })), { once: true })
      location.hash = '#/live/studio'
    }, 1000), { once: true })
  })
  expect(await openWindow(page)).toEqual({ inWindow: true, pressed: false, muted: false })
})

test('a wheel turns the sound down in a floating window that nobody has pressed, and the stream goes on', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Document Picture-in-Picture needs desktop Chromium')
  await watch(page)
  await page.evaluate(() => {
    const video = document.querySelector<HTMLVideoElement>('.main-video')!
    const speaker = document.querySelector('.volume-control')!
    const pip = Reflect.get(window, 'documentPictureInPicture') as EventTarget
    pip.addEventListener('enter', () => setTimeout(() => {
      speaker.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }))
      setTimeout(() => console.log(JSON.stringify({
        inWindow: video.ownerDocument !== document, pressed: video.ownerDocument.defaultView!.navigator.userActivation.hasBeenActive,
        volume: video.volume, paused: video.paused,
      })), 300)
    }, 1000), { once: true })
  })
  expect(await openWindow(page)).toEqual({ inWindow: true, pressed: false, volume: 0.95, paused: false })
})

test('a break does not stop the stream in a floating window that nobody has pressed', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Document Picture-in-Picture needs desktop Chromium')
  await choose(page, { overScreen: { enabled: true } })
  await play(page, { start: 16, end: 18 }, async () => {
    await silentSockets(page)
    await page.goto('/#/live/twitchdev')
  })
  await page.evaluate(() => {
    const [main, live] = [...document.querySelectorAll<HTMLVideoElement>('.player > video')]
    const states: object[] = []
    const note = () => states.push({ state: main!.dataset.breakState, main: [main!.paused, main!.muted], live: [live!.paused, live!.muted] })
    new MutationObserver(() => {
      const state = main!.dataset.breakState
      if (state !== 'alternate_playing' && state !== 'original_restored' && state !== 'original_fallback') return
      setTimeout(() => {
        note()
        if (state !== 'alternate_playing') console.log(JSON.stringify({
          inWindow: main!.ownerDocument !== document, pressed: main!.ownerDocument.defaultView!.navigator.userActivation.hasBeenActive, states,
        }))
      }, 300)
    }).observe(main!, { attributeFilter: ['data-break-state'] })
  })
  expect(await openWindow(page)).toEqual({ inWindow: true, pressed: false, states: [
    { state: 'alternate_playing', main: [false, true], live: [false, false] },
    { state: 'original_restored', main: [false, false], live: [true, true] },
  ] })
})
