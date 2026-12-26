import { expect, test, type Page } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { main, picture, play, status } from './continuity'
import { serve } from './fixture'

const toggle = (page: Page) => page.getByRole('checkbox', { name: 'Voice isolation' })
const menu = async (page: Page) => {
  await page.locator('section.player').hover()
  await page.getByRole('button', { name: 'Player settings' }).click()
}

// Meter the final connection, after volume and mute, without attaching a second source to either element.
const listen = async (page: Page, dir: string) => {
  // Chromium fetches audio worklet modules outside Playwright's page routes. Serve just that file
  // on the same loopback origin as the rest of the fixture, including the installed app's script policy.
  const file = readdirSync(dir + '/assets').find(name => /^voice-worklet-[\w-]+\.js$/.test(name))
  if (!file) throw Error('Missing worklet')
  const path = '/assets/' + file
  const script = readFileSync(dir + path)
  const server = createServer((request, response) => {
    if (request.url !== path) return response.writeHead(404).end()
    response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script)
  })
  page.once('close', () => { server.close(); server.closeAllConnections() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing worklet server')
  await page.addInitScript(() => {
    Reflect.set(window, 'mediaPage', true)
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
      if (args[0] === this.context.destination && this instanceof GainNode) {
        const meter = this.context.createAnalyser()
        Reflect.apply(connect, this, [meter])
        Reflect.set(window, 'voiceMeter', meter)
      }
      return Reflect.apply(connect, this, args)
    } as typeof connect
    const source = AudioContext.prototype.createMediaElementSource
    AudioContext.prototype.createMediaElementSource = function (element) {
      const sources = Reflect.get(window, 'voiceSources') ?? []
      sources.push(element.className)
      Reflect.set(window, 'voiceSources', sources)
      return source.call(this, element)
    }
  })
  return '127.0.0.1:' + address.port
}

const open = async (page: Page, dir = 'dist') => {
  const host = await listen(page, dir)
  await serve(page, dir, false, undefined, host)
  await page.route('**/fixture/tiles.mp4', route => route.fulfill({
    contentType: 'video/mp4', path: 'tests/fixtures/media/continuity/primary.mp4',
  }))
  await page.goto('http://' + host + '/#/clip/Demo')
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.main-video')?.currentTime ?? 0) > .2,
    undefined, { timeout: 12_000 })
  if (await main(page).evaluate((v: HTMLVideoElement) => v.muted)) {
    await page.locator('section.player').hover()
    await page.getByRole('button', { name: 'Unmute', exact: true }).click()
  }
  await menu(page)
}

const sources = (page: Page) => page.evaluate(() => Reflect.get(window, 'voiceSources') ?? [])
const level = (page: Page) => page.evaluate(() => {
  const meter = Reflect.get(window, 'voiceMeter') as AnalyserNode | undefined
  if (!meter) return -1
  const samples = new Float32Array(meter.fftSize)
  meter.getFloatTimeDomainData(samples)
  return Math.max(...samples.map(Math.abs))
})

for (const dir of ['build', 'dist']) {
  test('voice isolation in ' + dir + ' is opt-in and reversible without replacing the video or losing mute', async ({ page }) => {
    const requests: string[] = []
    page.on('request', request => {
      if (/\/(voice-worker|voice-worklet|dpdfnet)-/.test(request.url())) requests.push(new URL(request.url()).pathname)
    })
    await open(page, dir)
    const check = toggle(page)
    await expect(check).not.toBeChecked()
    expect(await sources(page)).toEqual([])
    expect(requests).toEqual([])
    const original = await main(page).elementHandle()
    // Activation and teardown must also work on a machine too busy for real-time filtering.
    // Keep the source muted while waiting for the processor, then check the original tone after switching back.
    await main(page).evaluate((v: HTMLVideoElement) => { v.muted = true })
    await check.check()
    await expect.poll(() => sources(page), { timeout: 12_000 }).toEqual(['main-video', 'break-preview'])
    await expect(check).toBeChecked()
    await expect(check).toHaveAttribute('aria-busy', 'false')
    await expect.poll(() => level(page)).toBe(0)
    await check.uncheck()
    await expect(main(page)).toHaveJSProperty('muted', true)
    await main(page).evaluate((v: HTMLVideoElement) => { v.muted = false })
    await expect.poll(() => level(page)).toBeGreaterThan(.014)
    await page.keyboard.press('Escape')
    await main(page).evaluate((v: HTMLVideoElement) => { v.muted = true })
    await menu(page)
    await check.check()
    await expect(check).toHaveAttribute('aria-busy', 'false')
    await expect(check).toBeChecked()
    expect(await sources(page)).toHaveLength(2)
    await expect.poll(() => level(page)).toBe(0)
    await check.uncheck()
    expect(await original!.evaluate((v: HTMLVideoElement) => v.isConnected && !v.paused && v.muted)).toBe(true)
    await page.evaluate(() => { location.hash = '#/chat/studio' })
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'voiceMeter')?.context.state)).toBe('closed')
  })
}

test('the voice output follows the live picture across the end of a break', async ({ page }) => {
  test.setTimeout(38_000)
  const host = await listen(page, 'build')
  await play(page, { host, end: 22 })
  await expect(picture(page)).toBeVisible()
  await page.getByLabel('Volume', { exact: true }).fill('0.8')
  await menu(page)
  await toggle(page).check()
  await expect.poll(() => sources(page)).toEqual(['main-video', 'break-preview'])
  const tone = () => page.evaluate(() => {
    const meter = Reflect.get(window, 'voiceMeter') as AnalyserNode
    meter.smoothingTimeConstant = 0
    const bins = new Float32Array(meter.frequencyBinCount)
    meter.getFloatFrequencyData(bins)
    const peak = Math.max(...bins)
    return peak > -80 ? Math.round(bins.indexOf(peak) * meter.context.sampleRate / meter.fftSize) : 0
  })
  await expect.poll(async () => Math.abs(await tone() - 880)).toBeLessThan(24)
  await expect(main(page)).toHaveJSProperty('muted', true)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 16_000 })
  await expect.poll(async () => Math.abs(await tone() - 440)).toBeLessThan(24)
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect(await sources(page)).toHaveLength(2)
})

test('a slow worker switches the filter off and leaves the original sound playing', async ({ page }) => {
  await open(page)
  await page.route(/\/voice-worker-[\w-]+\.js$/, route => route.fulfill({
    contentType: 'text/javascript', body: "onmessage = () => postMessage('ready')",
  }))
  await toggle(page).check()
  await expect(page.getByText('Voice isolation stopped. Try again.')).toBeVisible()
  await expect(toggle(page)).not.toBeChecked()
  await expect.poll(() => level(page)).toBeGreaterThan(.014)
  await expect(main(page)).toHaveJSProperty('paused', false)
})

test('turning voice isolation off during startup keeps the original player in control', async ({ page }) => {
  await open(page)
  const starting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(/\/voice-worker-[\w-]+\.js$/, async route => {
    starting.resolve()
    await release.promise
    await route.fulfill({ contentType: 'text/javascript', body: "onmessage = () => postMessage('ready')" })
  })
  try {
    const check = toggle(page)
    await check.check()
    await expect(check).toHaveAttribute('aria-busy', 'true')
    await starting.promise
    await check.uncheck()
    await expect(check).toHaveAttribute('aria-busy', 'false')
    release.resolve()
    const at = await main(page).evaluate((v: HTMLVideoElement) => v.currentTime)
    await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(at + .4)
    expect(await sources(page)).toEqual([])
    await expect(page.getByText('Voice isolation stopped. Try again.')).toHaveCount(0)
  } finally { release.resolve() }
})

test('an unavailable model never takes audio away from a playing video', async ({ page }) => {
  await open(page)
  await page.route(/\/voice-worker-[\w-]+\.js$/, route => route.fulfill({
    contentType: 'text/javascript', body: "onmessage = () => postMessage('failed')",
  }))
  await toggle(page).check()
  await expect(page.getByText('Voice isolation stopped. Try again.')).toBeVisible()
  await expect(toggle(page)).not.toBeChecked()
  expect(await sources(page)).toEqual([])
  await expect(main(page)).toHaveJSProperty('paused', false)
})

test('a player without media capture keeps its ordinary audio controls', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(HTMLMediaElement.prototype, 'captureStream')
    Reflect.deleteProperty(HTMLMediaElement.prototype, 'mozCaptureStream')
  })
  await open(page)
  await expect(page.getByLabel('Ambient mode', { exact: true })).toBeVisible()
  await expect(toggle(page)).toHaveCount(0)
  await expect(main(page)).toHaveJSProperty('paused', false)
})
