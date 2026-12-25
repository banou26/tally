import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { serve } from './fixture'

const vodMaster = [
  '#EXTM3U',
  '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="1080p60"',
  '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,VIDEO="chunked",FRAME-RATE=60.000',
  'https://d3vd9lfkzbru3h.cloudfront.net/demo/chunked/index-dvr.m3u8',
  '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p60",NAME="720p60"',
  '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,VIDEO="720p60",FRAME-RATE=60.000',
  'https://d3vd9lfkzbru3h.cloudfront.net/demo/720p60/index-dvr.m3u8',
].join('\n')

const vodPlaylist = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:10',
  '#EXTINF:10.000,', '0.ts',
  '#EXTINF:10.000,', '1.ts',
  '#EXTINF:10.000,', '2.ts',
].join('\n')

test('VOD download dialog lists qualities, trims custom timestamps and saves only selected segments', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(({ master, playlist }) => {
    Reflect.deleteProperty(window, 'showSaveFilePicker')
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'mediaPage', true)
    Reflect.set(window, 'downloadFixture', { master, playlist })
  }, { master: vodMaster, playlist: vodPlaylist })
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    return route.fulfill({ headers, json: { data: { video: { id: '400', title: 'Demo VOD', lengthSeconds: 30, game: { displayName: 'Art', name: 'Art', slug: 'art' }, owner: { login: 'studio', displayName: 'Studio' } } } } })
  })
  await page.goto('/#/video/400')
  await expect(page.locator('h1')).toContainText('Demo VOD')
  await page.getByRole('button', { name: /^(Choose recording range|Download)$/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Download video' })
  await expect(dialog).toBeVisible()
  const quality = dialog.getByLabel('Download quality')
  await expect(quality).toContainText('1080p60 (Source)')
  await expect(quality).toContainText('720p60')
  await quality.selectOption('1')
  await dialog.getByLabel('Start time').fill('00:00:10')
  await expect(dialog).toContainText('2 segments')
  await dialog.getByRole('button', { name: 'Full video' }).click()
  await expect(dialog).toContainText('3 segments')
  await dialog.getByLabel('Start time').fill('00:00:10')
  await dialog.getByLabel('End time').fill('00:00:20')
  await expect(dialog).toContainText('1 segment')
  await page.evaluate(() => Reflect.set(window, 'downloadedSegments', []))
  const downloadPromise = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download', exact: true }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('Demo VOD_400_00-00-10_00-00-20.ts')
  expect(readFileSync((await download.path())!, 'utf8')).toBe('1.ts')
  await expect(dialog).toContainText('Saved Demo VOD_400_00-00-10_00-00-20.ts')
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await expect(dialog).toHaveCount(0)
})

test('canceling an in-flight VOD download aborts segment fetches cleanly', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(({ master, playlist }) => {
    Reflect.deleteProperty(window, 'showSaveFilePicker')
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'mediaPage', true)
    Reflect.set(window, 'downloadFixture', { master, playlist, hangSegment: true })
  }, { master: vodMaster, playlist: vodPlaylist })
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    return route.fulfill({ headers, json: { data: { video: { id: '400', title: 'Demo VOD', lengthSeconds: 30, game: { displayName: 'Art', name: 'Art', slug: 'art' }, owner: { login: 'studio', displayName: 'Studio' } } } } })
  })
  await page.goto('/#/video/400')
  await expect(page.locator('h1')).toContainText('Demo VOD')
  await page.getByRole('button', { name: /^(Choose recording range|Download)$/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Download video' })
  await expect(dialog.getByLabel('Download quality')).toBeVisible()
  await dialog.getByRole('button', { name: 'Download', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'downloadAborted'))).toBe(true)
  await expect(dialog.getByRole('button', { name: 'Download', exact: true })).toBeVisible()
})

test('clip download dialog lists multiple resolutions and saves the chosen MP4', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'showSaveFilePicker')
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'mediaPage', true)
    Reflect.set(window, 'downloadFixture', {
      clipQualities: [
        { quality: '1080', sourceURL: 'https://d1ndex63qxojbr.cloudfront.net/clip-1080.mp4' },
        { quality: '480', sourceURL: 'https://d1ndex63qxojbr.cloudfront.net/clip-480.mp4' },
      ],
      unreachable: '/clip-480.mp4',
    })
  })
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    return route.fulfill({ headers, json: { data: { clip: { slug: 'Demo', title: 'Great Clip', game: { displayName: 'Art', name: 'Art', slug: 'art' }, broadcaster: { login: 'studio', displayName: 'Studio' } } } } })
  })
  const downloadPromise = page.waitForEvent('download')
  await page.goto('/#/clip/Demo')
  await expect(page.locator('h1')).toContainText('Great Clip')
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Download video' })
  const quality = dialog.getByLabel('Download quality')
  await expect(quality).toContainText('1080p')
  await expect(quality).toContainText('480p')
  await quality.selectOption('1')
  await dialog.getByRole('button', { name: 'Download', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Download failed. Try again.')
  await dialog.getByRole('button', { name: 'Download', exact: true }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('Great Clip_Demo.mp4')
  await expect(dialog).toContainText('Saved Great Clip_Demo.mp4')
})

test('Live channel exposes Download current broadcast and reports when no public recording exists', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'channelPage', true)
  })
  let status = 500
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query } = JSON.parse(route.request().postData() ?? '{}')
    if (query?.includes('TallyBroadcasts')) {
      if (status !== 200) return route.fulfill({ status, headers })
      return route.fulfill({ headers, json: { data: { user: { login: 'twitchdev', videos: { pageInfo: { hasNextPage: false }, edges: [] } } } } })
    }
    return route.fulfill({ headers, json: { data: { user: { login: 'twitchdev', displayName: 'TwitchDev' } } } })
  })
  await page.goto('/#/live/twitchdev')
  const dialog = page.getByRole('dialog', { name: 'Download video' })
  for (const [answer, words] of [[500, 'Download unavailable.'], [200, 'No public recording available yet.']] as const) {
    status = answer
    await page.getByRole('button', { name: 'More channel options' }).click()
    await page.getByRole('button', { name: 'Download current broadcast' }).click()
    await expect(dialog.getByRole('alert')).toHaveText(words)
    await dialog.getByRole('button', { name: 'Close' }).last().click()
    await expect(dialog).toHaveCount(0)
  }
})
