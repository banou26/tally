import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { serve } from './fixture'

// A server that Twitch names and no list knows yet.
const host = 'd1newserver00.cloudfront.net'
const folder = 'c19e8c475d45749581d5_cr_vanilla_316937014131_1797584650'
const fmp4Playlist = [
  '#EXTM3U',
  '#EXT-X-VERSION:6',
  '#EXT-X-TARGETDURATION:2',
  '#EXT-X-MEDIA-SEQUENCE:0',
  '#EXT-X-MAP:URI="init-0.mp4"',
  '#EXTINF:2.000,', '0-unmuted.mp4',
  '#EXTINF:2.000,', '1.mp4',
  '#EXTINF:2.000,', '2.mp4',
  '#EXTINF:2.000,', '3.mp4',
  '#EXTINF:2.000,', '4.mp4',
  '#EXTINF:2.000,', '5.mp4',
  '#EXT-X-ENDLIST',
].join('\n')

const gqlHeaders = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }

test('guest plays and downloads a forbidden sub-only VOD via CloudFront with muted rewrite and fMP4 init first', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(({ host, folder, playlist }) => {
    Reflect.deleteProperty(window, 'showSaveFilePicker')
    Object.assign(window, {
      catalogPage: true,
      mediaPage: true,
      forbidden: true,
      cdnArchiveFixture: { host, folder, playlist, qualities: ['chunked', '720p60', 'audio_only'] },
    })
  }, { host, folder, playlist: fmp4Playlist })
  await page.route('https://gql.twitch.tv/gql', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: gqlHeaders })
    const { query } = JSON.parse(route.request().postData() ?? '{}')
    if (query?.includes('TallyVideoArchive')) {
      return route.fulfill({
        headers: gqlHeaders,
        json: {
          data: {
            video: {
              id: '2961971407',
              broadcastType: 'ARCHIVE',
              animatedPreviewURL: `https://${host}/${folder}/storyboards/2961971407-strip-0.jpg`,
            },
          },
        },
      })
    }
    return route.fulfill({
      headers: gqlHeaders,
      json: {
        data: {
          video: {
            id: '2961971407',
            title: 'Members Only Stream',
            lengthSeconds: 12,
            game: { displayName: 'Art', name: 'Art', slug: 'art' },
            owner: { login: 'cr_vanilla', displayName: 'CR_VanilLa' },
          },
        },
      },
    })
  })

  await page.goto('/#/video/2961971407')
  const video = page.locator('video.main-video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 2 &&
    v.getVideoPlaybackQuality().totalVideoFrames > 2)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'cdnMediaFetched'))).toContain('0-muted.mp4')
  await expect(page.getByRole('button', { name: /^(Choose recording range|Download)$/ })).toBeVisible()

  await page.getByRole('button', { name: /^(Choose recording range|Download)$/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Download video' })
  const quality = dialog.getByLabel('Download quality')
  await expect(quality).toContainText('Source')
  await expect(quality).toContainText('720p60')
  await expect(quality).toContainText('Audio Only')

  await dialog.getByLabel('Start time').fill('00:00:00')
  await dialog.getByLabel('End time').fill('00:00:04')
  await page.evaluate(() => Reflect.set(window, 'cdnMediaFetched', []))
  const downloadPromise = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download', exact: true }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('Members Only Stream_2961971407_00-00-00_00-00-04.mp4')
  const savedBytes = readFileSync((await download.path())!)
  const fixtureBytes = readFileSync('tests/fixtures/media/tiles.mp4')
  expect(savedBytes.subarray(0, 821).equals(fixtureBytes.subarray(0, 821))).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'cdnMediaFetched').slice(0, 2))).toEqual(['init-0.mp4', '0-muted.mp4'])

  // Switching to Audio Only uses .m4a for fMP4 archives.
  await dialog.getByRole('button', { name: 'Download another' }).click()
  await quality.selectOption('2')
  await expect(dialog).toContainText('.m4a')
  await page.keyboard.press('Escape')

  // What broke off comes back at the same place, although the archive is only found on the second question.
  await video.evaluate((v: HTMLVideoElement) => {
    v.pause()
    v.currentTime = 7
  })
  const place = () => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 2 && Math.round(v.currentTime))
  await expect.poll(place).toBe(7)
  await video.evaluate((v: HTMLVideoElement) => { v.dispatchEvent(new Event('error')) })
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible()
  await expect.poll(place).toBe(7)
  await expect(video).toHaveJSProperty('paused', true)
})

test('Find unlisted probes a stream ID and start time, shows found actions or not found, and fits 320px width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 670 })
  await serve(page, 'dist')
  await page.addInitScript(({ host, folder, playlist }) => {
    Object.assign(window, {
      catalogPage: true,
      channelPage: true,
      cdnArchiveFixture: { host, folder, playlist, qualities: ['chunked', '720p60'] },
    })
  }, { host, folder, playlist: fmp4Playlist })
  await page.route('https://gql.twitch.tv/gql', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: gqlHeaders })
    const { query } = JSON.parse(route.request().postData() ?? '{}')
    if (query?.includes('TallyBroadcasts')) {
      return route.fulfill({ headers: gqlHeaders, json: { data: { user: { login: 'cr_vanilla', videos: { pageInfo: { hasNextPage: false }, edges: [] } } } } })
    }
    if (query?.includes('TallyLiveArchiveSeed')) {
      return route.fulfill({
        headers: gqlHeaders,
        json: {
          data: {
            user: {
              login: 'cr_vanilla',
              stream: null,
              videos: { edges: [{ node: { animatedPreviewURL: `https://${host}/${folder}/storyboards/1-strip-0.jpg` } }] },
            },
          },
        },
      })
    }
    return route.fulfill({ headers: gqlHeaders, json: { data: { user: { login: 'cr_vanilla', displayName: 'CR_VanilLa' } } } })
  })

  await page.goto('/#/live/cr_vanilla')
  const shelf = page.locator('.library')
  await shelf.getByRole('button', { name: 'Recent broadcasts' }).click()
  await shelf.getByRole('button', { name: 'Find unlisted' }).click()
  expect(await shelf.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)

  await shelf.getByLabel('Stream ID').fill('316937014131')
  await shelf.getByLabel('Start time (UTC)').fill('1797584650')
  await shelf.getByRole('button', { name: 'Find', exact: true }).click()
  await expect(shelf.getByRole('button', { name: 'Watch', exact: true })).toBeVisible()
  await expect(shelf.getByRole('button', { name: 'Download', exact: true })).toBeVisible()
  expect(await shelf.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)

  await shelf.getByLabel('Stream ID').fill('999999999999')
  await shelf.getByLabel('Start time (UTC)').fill('1797584650')
  await page.evaluate(() => Reflect.set(window, 'cdnArchiveFixture', { host: 'd3vd9lfkzbru3h.cloudfront.net', folder: 'nope', playlist: '' }))
  await shelf.getByRole('button', { name: 'Find', exact: true }).click()
  await expect(shelf.getByText('Archive not found.')).toBeVisible()
})
