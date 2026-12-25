import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { button, open, writes } from './chat-fixture'
import { movableClock, serve } from './fixture'

/** Twitch's copy of the moment: 70 seconds from the start of the broadcast. */
const piece = 'https://d1ndex63qxojbr.cloudfront.net/raw/piece.mp4?Policy=p&Signature=s&Key-Pair-Id=k'
const gone = piece.replace('piece', 'gone')

/** Forty seconds of the broadcast lie before the first second that the player holds. */
const counted = (page: Page) => page.addInitScript(() => {
  const { fetch } = window
  window.fetch = async (...request) => {
    const response = await fetch(...request)
    if (!String(request[0]).includes('/fixture/tiles.m3u8')) return response
    return new Response((await response.text()).replace('#EXT-X-MEDIA-SEQUENCE', '#EXT-X-TWITCH-ELAPSED-SECS:40.000\n#EXT-X-MEDIA-SEQUENCE'), response)
  }
})

type Answers = Record<string, unknown>
/** What Twitch answers here, and the file it cuts a clip from. */
const twitch = async (page: Page, answers: Answers = {}) => {
  const body = gunzipSync(readFileSync('tests/fixtures/media/seek.mp4.gz'))
  await page.route('https://d1ndex63qxojbr.cloudfront.net/**', route => {
    if (route.request().url() === gone) return route.fulfill({ status: 403 })
    const from = Number(/^bytes=(\d+)-/.exec(route.request().headers().range ?? '')?.[1] ?? 0)
    return route.fulfill({ status: 206, body: body.subarray(from), headers: {
      'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-range': 'bytes ' + from + '-' + (body.length - 1) + '/' + body.length,
    } })
  })
  await page.evaluate(({ answers, piece }) => {
    Object.assign(window, { clipAnswers: {
      TallyClipChannel: { user: { id: '1', login: 'lake', stream: { id: '777' } } },
      TallyClipPermission: { canCreateClip: { isAllowed: true, errorCode: null, requiredFollowingLengthMinutes: 0 } },
      TallyClipPiece: { createRawMedia: { rawMedia: { id: 'raw1', status: 'CREATING', assets: null }, error: null } },
      TallyClipPieceStatus: { rawMedia: { id: 'raw1', status: 'CREATED', assets: [
        { aspectRatio: .5625, renditions: [{ duration: 70, sourceURL: piece.replace('piece', 'upright') }] },
        { aspectRatio: 1.7777777, renditions: [{ duration: 70, sourceURL: piece }] },
      ] } },
      TallyMakeClip: { createClipFromRawMedia: { clip: { slug: 'QuietLake-1' }, error: null } },
      ...answers,
    } })
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => Reflect.get(window, 'clipAnswers')[name]
  }, { answers, piece })
}
/** `null` stands for an answer that never comes. */
const answer = (page: Page, name: string, value: unknown) => page.evaluate(([name, value]) => {
  Reflect.get(window, 'clipAnswers')[name as string] = value ?? new Promise(() => {})
}, [name, value])
const made = async (page: Page) => (await writes(page)).filter(({ name }: { name: string }) => name === 'TallyMakeClip')

const moment = (page: Page) => page.getByRole('dialog', { name: 'Clip a moment' })
const room = async (page: Page, answers?: Answers) => {
  await counted(page)
  await open(page)
  await twitch(page, answers)
  await button(page, 'Clip a moment').click()
  return moment(page)
}
const clip = (page: Page) => page.getByRole('dialog', { name: 'Make a Twitch clip' })
const editor = async (page: Page, answers?: Answers) => {
  const live = await room(page, answers)
  await live.getByRole('button', { name: 'Make a Twitch clip' }).click()
  await expect(live).toHaveCount(0)
  return clip(page)
}

test('a clip is cut from Twitch’s own copy of the chosen moment, and its link can be sent', async ({ page }) => {
  const live = await room(page)
  const end = Number((await live.getByLabel('End time').inputValue()).split(':')[1])
  await live.getByRole('button', { name: 'Make a Twitch clip' }).click()
  const panel = clip(page)
  await expect(panel).toContainText('Getting this moment from Twitch…')
  // The moment that was chosen, a short one, takes Twitch's least length here.
  await expect(panel.getByLabel('End time')).toHaveValue('1:0' + (end - 20))
  await expect(panel.getByLabel('Start time')).toHaveValue('0:' + (end + 35))
  expect(await writes(page)).toMatchObject([{ name: 'TallyClipPiece', variables: { input: { broadcastID: '777', offsetSeconds: end + 40 } } }])
  // Each handle shows the picture it stands on, out of the version that is not upright.
  const video = panel.locator('video')
  await expect(video).toHaveAttribute('src', piece)
  const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
  await expect.poll(time).toBe(end + 35)
  await panel.getByLabel('Start time').fill('0:10')
  await expect.poll(time).toBe(10)
  await expect(panel.getByRole('button', { name: 'Make clip · 0:' + (end + 30) })).toBeEnabled()
  await panel.getByLabel('End time').fill('0:22')
  await expect.poll(time).toBe(22)
  await panel.getByLabel('Title').fill('  A quiet jump ')
  await panel.getByRole('button', { name: 'Make clip · 0:12' }).click()
  await expect(panel.getByRole('status')).toHaveText('Your clip is ready.')
  expect(await made(page)).toMatchObject([{ variables: { input: {
    rawMediaID: 'raw1', title: 'A quiet jump', segments: [{ offsetSeconds: 10, durationSeconds: 12 }], shouldFeature: false, shouldIncludeCaptions: false,
  } } }])
  await panel.getByRole('button', { name: 'Copy link' }).click()
  await expect(panel.getByRole('button', { name: 'Copied!' })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'copied'))).toBe('https://clips.twitch.tv/QuietLake-1')
  await panel.getByRole('link', { name: 'Watch clip' }).click()
  await expect(page).toHaveURL(/#\/clip\/QuietLake-1$/)
  await expect(panel).toHaveCount(0)
})

test('while Twitch makes the clip, only Close closes the panel', async ({ page }) => {
  const panel = await editor(page)
  await answer(page, 'TallyMakeClip', null)
  await panel.getByRole('button', { name: /^Make clip/ }).click()
  await expect(panel).toContainText('Making the clip…')
  await page.mouse.click(5, 300)
  await page.keyboard.press('Escape')
  // Nor does the browser by itself, as with Back on a phone.
  await page.evaluate(() => window.addEventListener('keydown', event => event.stopImmediatePropagation(), { capture: true }))
  await page.keyboard.press('Escape')
  await expect(panel).toContainText('Making the clip…')
  // The page's own keys wait for as long as a dialog is open.
  await expect(panel).toHaveAttribute('open', '')
  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(panel).toHaveCount(0)
})

test('only lengths and titles that Twitch takes can be sent, and once', async ({ page }) => {
  const panel = await editor(page)
  const make = panel.getByRole('button', { name: /^Make clip/ })
  await expect(make).toBeEnabled()
  await expect(panel.getByRole('button', { name: 'Full buffer' })).toHaveCount(0)
  await panel.getByLabel('Start time').fill('0:05')
  await panel.getByLabel('End time').fill('1:06')
  await expect(panel.getByRole('alert')).toHaveText('A clip is 5 to 60 seconds long.')
  await expect(make).toBeDisabled()
  await panel.getByLabel('End time').fill('0:09')
  await expect(panel.getByRole('alert')).toHaveText('A clip is 5 to 60 seconds long.')
  await expect(make).toBeDisabled()
  await panel.getByRole('button', { name: '1 min' }).click()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expect(panel.getByRole('button', { name: 'Make clip · 1:00' })).toBeEnabled()
  await panel.getByLabel('Title').fill('   ')
  await expect(make).toBeDisabled()
  await panel.getByLabel('Title').fill('x'.repeat(101))
  await expect(panel.getByLabel('Title')).toHaveValue('x'.repeat(100))
  // Two presses before the page has drawn the first one.
  await make.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
  await expect(panel.getByRole('status')).toHaveText('Your clip is ready.')
  expect(await made(page)).toHaveLength(1)
})

test('Twitch’s no is one short line, and the title or the moment can be changed after it', async ({ page }) => {
  const panel = await editor(page, { TallyClipPermission: { canCreateClip: { isAllowed: false, errorCode: 'FOLLOWING_LENGTH_REQUIREMENT_NOT_MET', requiredFollowingLengthMinutes: 10 } } })
  await expect(panel.getByRole('alert')).toHaveText('Follow this channel for 10 minutes to clip it.')
  expect(await writes(page)).toEqual([])
  const asked = () => page.evaluate(() => Reflect.get(window, 'chatOperations').filter((item: { name: string }) => item.name === 'TallyClipChannel').length)
  // For one frame after the press, the line before it is still there.
  const retry = async () => {
    const before = await asked()
    await panel.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(asked).toBe(before + 1)
  }
  await answer(page, 'TallyClipPermission', { canCreateClip: { isAllowed: false, errorCode: 'USER_NOT_FOLLOWING', requiredFollowingLengthMinutes: 0 } })
  await retry()
  await expect(panel.getByRole('alert')).toHaveText('Follow this channel to clip it.')
  await answer(page, 'TallyClipPermission', { canCreateClip: { isAllowed: true } })
  await answer(page, 'TallyClipPiece', { createRawMedia: { rawMedia: null, error: { code: 'CHANNEL_NOT_CLIPPABLE' } } })
  await retry()
  await expect(panel.getByRole('alert')).toHaveText('This channel can’t be clipped.')
  await answer(page, 'TallyClipPiece', { createRawMedia: { rawMedia: { id: 'raw1', status: 'CREATING' }, error: null } })
  const ready = await page.evaluate(() => Reflect.get(window, 'clipAnswers').TallyClipPieceStatus)
  for (const status of [
    { rawMedia: { id: 'raw1', status: 'FAILED', assets: null } },
    { rawMedia: { id: 'raw1', status: 'CREATED', assets: [{ aspectRatio: 1.78, renditions: [{ duration: 70, sourceURL: gone }] }] } },
  ]) {
    await answer(page, 'TallyClipPieceStatus', status)
    await retry()
    await expect(panel.getByRole('alert')).toHaveText('Couldn’t make a clip. Try again.')
  }
  await answer(page, 'TallyClipPieceStatus', ready)
  await answer(page, 'TallyMakeClip', { createClipFromRawMedia: { clip: null, error: 'TITLE_FAILED' } })
  await retry()
  await panel.getByRole('button', { name: /^Make clip/ }).click()
  await expect(panel.getByRole('alert')).toHaveText('Twitch doesn’t allow this title.')
  await answer(page, 'TallyMakeClip', { createClipFromRawMedia: { clip: null, error: 'CATALOG_DETECTED' } })
  await panel.getByRole('button', { name: /^Make clip/ }).click()
  await expect(panel.getByRole('alert')).toHaveText('Twitch found protected music here. Choose another moment.')
  await answer(page, 'TallyMakeClip', { createClipFromRawMedia: null })
  await panel.getByRole('button', { name: /^Make clip/ }).click()
  await expect(panel.getByRole('alert')).toHaveText('Couldn’t confirm the clip. Look in My clips before you try again.')
  // Nothing has been sent when the viewer says no to FKN.
  await page.evaluate(() => { Reflect.set(window, 'denyChatWrite', true) })
  await panel.getByRole('button', { name: /^Make clip/ }).click()
  await expect(panel.getByRole('alert')).toHaveText('Permission declined.')
})

test('the stream is quiet while the clip plays, and the panel outlives the stream', async ({ page }) => {
  const panel = await editor(page)
  const video = panel.locator('video')
  const main = page.locator('video.main-video')
  const sound = () => page.evaluate(() => ['.clip-piece', '.main-video'].map(name => document.querySelector<HTMLVideoElement>(name)!).map(v => v.muted || v.paused))
  await expect(panel.getByRole('button', { name: 'Preview', exact: true })).toBeEnabled()
  await main.evaluate((v: HTMLVideoElement) => { v.muted = false; v.volume = .3 })
  expect(await sound()).toEqual([true, false])
  const length = panel.getByRole('button', { name: '10 s', exact: true })
  await length.click()
  // So slow that it cannot end by itself in here.
  await video.evaluate((v: HTMLVideoElement) => { v.playbackRate = .1 })
  await panel.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect.poll(sound).toEqual([false, true])
  // The length that is chosen already changes nothing.
  const time = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  await length.click()
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(time + 5)
  expect(await sound()).toEqual([false, true])
  await expect(video).toHaveJSProperty('volume', .3)
  await panel.getByRole('button', { name: 'Stop preview' }).click()
  await expect.poll(sound).toEqual([true, false])
  await expect(video).toHaveJSProperty('paused', true)
  await page.evaluate(() => Reflect.set(window, 'broadcastEnded', true))
  await main.evaluate((v: HTMLVideoElement) => v.dispatchEvent(new Event('ended')))
  await panel.getByRole('button', { name: /^Make clip/ }).click()
  await expect(panel.getByRole('status')).toHaveText('Your clip is ready.')
})

test('a clip belongs to the account it was begun with', async ({ page }) => {
  const panel = await editor(page)
  await expect(panel.getByRole('button', { name: /^Make clip/ })).toBeEnabled()
  // What another tab's Log Out and sign-in do here.
  const elsewhere = (choice: '1' | '') => page.evaluate(choice => {
    localStorage.setItem('tally.reconnect', choice)
    window.dispatchEvent(new StorageEvent('storage', { key: 'tally.reconnect', newValue: choice, storageArea: localStorage }))
  }, choice)
  await elsewhere('')
  await expect(button(page, 'Sign in to chat')).toBeVisible()
  await expect(panel).toHaveCount(0)
  await elsewhere('1')
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  await expect(panel).toHaveCount(0)
})

for (const full of [false, true]) test('a guest signs in from the panel' + (full ? ' in full screen' : '') + ', and then clips the moment that was chosen before', async ({ page }) => {
  await counted(page)
  await serve(page, 'dist')
  await page.addInitScript(() => Object.assign(window, { channelPage: true, accountOptions: { chat: {} } }))
  await page.goto('/#/live/lake')
  await twitch(page)
  await button(page, 'Clip a moment').click()
  const live = moment(page)
  await live.getByLabel('Start time').fill('0:02')
  await live.getByLabel('End time').fill('0:09')
  if (full) await page.locator('section.player').evaluate(async node => {
    await node.requestFullscreen()
    await new Promise(requestAnimationFrame)
  })
  const signIn = live.getByRole('button', { name: 'Sign in to make a Twitch clip' })
  await signIn.click()
  const form = page.getByRole('dialog', { name: 'Sign in to Twitch' })
  await expect(form).toBeVisible()
  if (!full) {
    // One Escape closes the form alone.
    await page.keyboard.press('Escape')
    await expect(form).toBeHidden()
    await expect(live).toBeVisible()
    await signIn.click()
  }
  await form.frameLocator('iframe[title="Twitch sign-in"]').getByRole('button', { name: 'Continue' }).click()
  const make = live.getByRole('button', { name: 'Make a Twitch clip' })
  await expect(make).toBeEnabled()
  // It took so long that the player no longer has this part.
  await page.locator('video.main-video').evaluate((v: HTMLVideoElement) => {
    Object.defineProperty(v, 'buffered', { value: { length: 1, start: () => 12, end: () => v.duration } })
    v.dispatchEvent(new Event('timeupdate'))
  })
  await expect(live.getByRole('alert')).toContainText('Choose times between 0:12')
  await expect(live.getByLabel('Start time')).toHaveValue('0:02')
  await make.click()
  await expect(clip(page).getByLabel('Start time')).toHaveValue('0:42')
  await expect(clip(page).getByLabel('End time')).toHaveValue('0:49')
  expect(await writes(page)).toMatchObject([{ name: 'TallyClipPiece', variables: { input: { offsetSeconds: 49 } } }])
})

test('what was chosen stays when Twitch has to cut the piece again', async ({ page }) => {
  // A piece shorter than a minute fits a clip as a whole, but it is no buffer.
  const short = { rawMedia: { id: 'raw1', status: 'CREATED', assets: [{ aspectRatio: 1.78, renditions: [{ duration: 50, sourceURL: piece }] }] } }
  const panel = await editor(page, { TallyClipPieceStatus: short })
  const make = panel.getByRole('button', { name: 'Make clip · 0:20' })
  await panel.getByLabel('Start time').fill('0:10')
  await panel.getByLabel('End time').fill('0:30')
  await panel.getByLabel('Title').fill('My own words')
  await expect(panel.locator('.range-presets button')).toHaveText(['10 s', '20 s', '30 s', '1 min'])
  await panel.locator('video').dispatchEvent('error')
  await expect(panel.getByRole('alert')).toHaveText('Couldn’t make a clip. Try again.')
  await panel.getByRole('button', { name: 'Retry' }).click()
  await answer(page, 'TallyMakeClip', { createClipFromRawMedia: { clip: null, error: 'RAW_MEDIA_NOT_FOUND' } })
  await make.click()
  await expect(panel.getByRole('alert')).toHaveText('Couldn’t make a clip. Try again.')
  await answer(page, 'TallyMakeClip', { createClipFromRawMedia: { clip: { slug: 'QuietLake-1' }, error: null } })
  await panel.getByRole('button', { name: 'Retry' }).click()
  await make.click()
  await expect(panel.getByRole('status')).toHaveText('Your clip is ready.')
  expect((await made(page)).at(-1)).toMatchObject({ variables: { input: { title: 'My own words', segments: [{ offsetSeconds: 10, durationSeconds: 20 }] } } })
})

test('a page of Twitch that hangs over the clip is not used again', async ({ page }) => {
  await movableClock(page)
  const panel = await editor(page)
  const make = panel.getByRole('button', { name: /^Make clip/ })
  await answer(page, 'TallyMakeClip', null)
  await make.click()
  await expect.poll(async () => (await made(page)).length).toBe(1)
  const hung = await page.getByTitle('Twitch account').elementHandle()
  // The limit begins again whenever the viewer answers FKN, which the chat can ask for in the meantime.
  await expect(async () => {
    await page.clock.fastForward(45_000)
    await expect(panel.getByRole('alert')).toBeVisible({ timeout: 500 })
  }).toPass()
  await expect(panel.getByRole('alert')).toHaveText('Couldn’t confirm the clip. Look in My clips before you try again.')
  expect(await hung!.evaluate(node => node.isConnected)).toBe(false)
  await answer(page, 'TallyMakeClip', { createClipFromRawMedia: { clip: { slug: 'QuietLake-1' }, error: null } })
  await make.click()
  await expect(panel.getByRole('status')).toHaveText('Your clip is ready.')
})

test('the stream’s title ends between two characters where it is too long for a clip', async ({ page }) => {
  const text = 'x'.repeat(96)
  await page.addInitScript(title => {
    const { fetch } = window
    window.fetch = async (...request) => String(request[1]?.body).includes('query TallyChannel(')
      ? Response.json({ data: { user: { id: '1', login: 'lake', displayName: 'Lake', stream: { type: 'live', title } } } }) : fetch(...request)
  }, text + '\u{1F468}\u200D\u{1F469}\u200D\u{1F467} in the garden')
  const panel = await editor(page)
  await expect(panel.getByLabel('Title')).toHaveValue(text)
})

test('a stream without Twitch’s own count has no clip to offer', async ({ page }) => {
  await open(page)
  await button(page, 'Clip a moment').click()
  const live = page.getByRole('dialog', { name: 'Clip a moment' })
  await expect(live.getByRole('button', { name: 'Save selection' })).toBeEnabled()
  await expect(live.getByRole('button', { name: /Twitch clip/ })).toHaveCount(0)
  // It closes with the page it is on, also when the stream goes on in the mini player.
  await page.evaluate(() => { location.hash = '#/library' })
  await expect(page.getByRole('complementary', { name: 'Mini player' })).toBeVisible()
  await expect(live).toHaveCount(0)
})
