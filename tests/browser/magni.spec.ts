import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'

import { olderFirefox, serve } from './fixture'

const listen = (page: Page) => page.evaluate(() => {
  const channel = new MessageChannel()
  const output = document.querySelector('output')!
  output.textContent = ''
  channel.port1.onmessage = ({ data }) => {
    if (data instanceof ArrayBuffer) {
      output.textContent = 'audio'
      Reflect.set(window, 'recording', data)
    } else output.textContent = data
  }
  document.querySelector('iframe')!.contentWindow!.postMessage({ type: 'magni:listen@1' }, 'https://tally.test', [channel.port2])
  Reflect.set(window, 'cancelRequest', () => channel.port1.postMessage('cancel'))
})

const open = async (page: Page, options: { host?: string, offline?: boolean, live?: boolean } = {}) => {
  const host = options.host ?? 'https://magni.fkn.app'
  await serve(page)
  await page.route(host + '/', route => route.fulfill({
    contentType: 'text/html',
    body: '<iframe src="https://tally.test/39daph" allow="autoplay" width="960" height="650"></iframe><output></output>',
  }))
  await page.addInitScript(({ offline, live }) => {
    Object.assign(window, { mediaPage: true, broadcastEnded: !live, playlistStatus: offline ? 404 : 0 })
  }, options)
  const dir = 'tests/fixtures/media/continuity/primary'
  await page.route('https://tally.test/fixture/tiles.m3u8', route => route.fulfill({
    body: readFileSync(dir + '.m3u8', 'utf8').replaceAll('primary.mp4', 'tiles.mp4'),
  }))
  await page.route('https://tally.test/fixture/tiles.mp4', route => {
    const bytes = readFileSync(dir + '.mp4')
    const range = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? '')
    if (!range) return route.fulfill({ body: bytes })
    return route.fulfill({
      status: 206, body: bytes.subarray(Number(range[1]), Number(range[2]) + 1),
      headers: { 'Content-Range': 'bytes ' + range[1] + '-' + range[2] + '/' + bytes.length },
    })
  })
  await page.goto(host)
  const frame = page.frameLocator('iframe').first()
  const video = frame.locator('video.main-video')
  if (options.offline) await expect(frame.getByText('Channel is offline')).toBeVisible()
  else await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(0)
  return { frame, video, share: frame.getByRole('button', { name: 'Share 8 seconds' }), output: page.locator('output') }
}

test('only a viewer-approved request receives one short clip of the playing channel', async ({ page }) => {
  const { share, output, video } = await open(page)
  await listen(page)
  await expect(share).toBeVisible()
  await expect(output).toHaveText('consent')
  await share.click()
  await expect(output).toHaveText('listening')
  await expect(output).toHaveText('audio', { timeout: 13_000 })
  const clip = await page.evaluate(async () => {
    const audio = await new OfflineAudioContext(1, 1, 16_000).decodeAudioData(Reflect.get(window, 'recording'))
    return { seconds: audio.duration, audible: audio.getChannelData(0).some(sample => Math.abs(sample) > .001) }
  })
  expect(clip.seconds).toBeGreaterThan(6)
  expect(clip.seconds).toBeLessThan(10)
  expect(clip.audible).toBe(true)
  expect(await video.evaluate(el => (el as HTMLVideoElement).paused)).toBe(false)
  await listen(page)
  await expect(share).toBeVisible()
  await page.evaluate(() => Reflect.get(window, 'cancelRequest')())
  await expect(share).toHaveCount(0)
})

test('declining sharing leaves Tally playing and returns no audio', async ({ page }) => {
  const { frame, output, video } = await open(page)
  await listen(page)
  await frame.getByRole('button', { name: 'Not now', exact: true }).click()
  await expect(output).toHaveText('declined')
  expect(await page.evaluate(() => Reflect.has(window, 'recording'))).toBe(false)
  expect(await video.evaluate(el => (el as HTMLVideoElement).paused)).toBe(false)
})

for (const live of [false, true]) test('an offline channel reports offline without offering to share' + (live ? ', also once its stream has ended' : ''), async ({ page }) => {
  const { frame, video, share, output } = await open(page, { offline: !live, live })
  if (live) await expect.poll(async () => {
    await video.evaluate((v: HTMLVideoElement) => {
      Reflect.set(window, 'broadcastEnded', true)
      if (v.buffered.length) v.currentTime = v.buffered.end(v.buffered.length - 1) - .1
    })
    return frame.locator('.offline-hero').count()
  }, { timeout: 15_000 }).toBe(1)
  await listen(page)
  await expect(output).toHaveText('offline')
  await expect(share).toHaveCount(0)
})

test('a browser that could only silence the player says so without asking the viewer', async ({ page }) => {
  const silenced = await olderFirefox(page)
  const { share, output, video } = await open(page)
  await listen(page)
  await expect(output).toHaveText('unavailable')
  await expect(share).toHaveCount(0)
  expect(silenced).toEqual([])
  expect(await video.evaluate(el => (el as HTMLVideoElement).paused)).toBe(false)
})

test('embedding Tally from another origin does not enable audio requests', async ({ page }) => {
  const { video, share, output } = await open(page, { host: 'https://other.test' })
  await listen(page)
  await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(1)
  await expect(share).toHaveCount(0)
  await expect(output).toBeEmpty()
})

test('stopping sharing discards the in-flight clip without stopping playback', async ({ page }) => {
  const { frame, output, share, video } = await open(page)
  await listen(page)
  await share.click()
  await expect(output).toHaveText('listening')
  await frame.getByRole('button', { name: 'Stop sharing' }).click()
  await expect(output).toHaveText('declined')
  expect(await page.evaluate(() => Reflect.has(window, 'recording'))).toBe(false)
  expect(await video.evaluate(el => (el as HTMLVideoElement).paused)).toBe(false)
})

test('pausing during sharing immediately drops the clip', async ({ page }) => {
  const { output, share, video } = await open(page)
  await listen(page)
  await share.click()
  await expect(output).toHaveText('listening')
  await video.evaluate(el => (el as HTMLVideoElement).pause())
  await expect(output).toHaveText('idle', { timeout: 2_000 })
  expect(await page.evaluate(() => Reflect.has(window, 'recording'))).toBe(false)
})

test('a slow start and late approval still leave time for one recording', async ({ page }) => {
  await page.clock.install()
  const { share, video, output, frame } = await open(page)
  await video.evaluate(el => (el as HTMLVideoElement).pause())
  await listen(page)
  await expect(output).toHaveText('ready', { timeout: 1_500 })
  await page.clock.fastForward(25_000)
  await expect(share).toHaveCount(0)
  await video.evaluate(el => (el as HTMLVideoElement).play())
  await expect(share).toBeVisible()
  await expect(output).toHaveText('consent')
  await page.clock.fastForward(50_000)
  await share.click()
  await expect(output).toHaveText('listening')
  await frame.getByRole('button', { name: 'Stop sharing' }).click()
  await expect(output).toHaveText('declined')
})

test('Stop sharing releases captured tracks even when the recorder drops its stop event', async ({ page }) => {
  const { share, frame, video, output } = await open(page)
  await video.evaluate(el => {
    const element = el as HTMLVideoElement & { captureStream: () => MediaStream, mozCaptureStream?: () => MediaStream }
    const capture = (element.captureStream ?? element.mozCaptureStream)!.bind(element)
    element.captureStream = () => {
      const stream = capture()
      Reflect.set(window, 'captureTracks', stream.getTracks())
      return stream
    }
    const stop = MediaRecorder.prototype.stop
    MediaRecorder.prototype.stop = function () {
      this.onstop = null
      stop.call(this)
    }
  })
  await listen(page)
  await share.click()
  await expect(output).toHaveText('listening')
  await frame.getByRole('button', { name: 'Stop sharing' }).click()
  await expect(output).toHaveText('declined')
  await expect.poll(() => video.evaluate(() => (Reflect.get(window, 'captureTracks') as MediaStreamTrack[])
    .every(track => track.readyState === 'ended')), { timeout: 1_500 }).toBe(true)
})

test('switching channels cancels an approved sample and does not authorize the next player', async ({ page }) => {
  const { video, share, output } = await open(page)
  await listen(page)
  await share.click()
  await expect(output).toHaveText('listening')
  await video.evaluate(() => { location.hash = '#/live/twitchdev' })
  await expect(output).toHaveText('changed')
  await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(0)
  await expect(share).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.has(window, 'recording'))).toBe(false)
})
