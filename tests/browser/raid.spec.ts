import { expect, test, type Page } from '@playwright/test'
import { choose, serve } from './fixture'

const cdn = 'https://static-cdn.jtvnw.net/jtv_user_pictures/'
const lake = {
  target_id: '77', target_login: 'lake', target_display_name: 'Lake', target_profile_image: cdn + 'lake.png',
  target_stream_name: 'Evening at the water', target_stream_category: 'Art', target_viewer_count: '11409',
}
const raid = (id: string, type = 'raid_update_v2') => ({ type, raid: { id, source_login: 'studio', viewer_count: 800, ...lake } })

/** Watch Studio's stream, with a line to what Twitch announces about it. */
const watch = async (page: Page, build = 'dist') => {
  await serve(page, build)
  const topics = new Map<string, (news: object) => void>()
  await page.routeWebSocket('wss://hermes.twitch.tv/**', ws => {
    ws.onMessage(text => {
      const { subscribe } = JSON.parse(String(text))
      topics.set(subscribe.pubsub.topic, news => ws.send(JSON.stringify({
        type: 'notification', notification: { type: 'pubsub', subscription: { id: subscribe.id }, pubsub: JSON.stringify(news) },
      })))
    })
    ws.send(JSON.stringify({ type: 'welcome', welcome: { keepaliveSec: 15 } }))
  })
  await page.addInitScript(() => Object.assign(window, { catalogPage: true, channelPage: true }))
  await page.route('https://static-cdn.jtvnw.net/**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="70" height="70"><rect width="70" height="70" fill="#4a7"/></svg>',
  }))
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID, Content-Type' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = route.request().postDataJSON()
    const user = { id: '42', login: variables.login, displayName: 'Studio', profileImageURL: cdn + 'studio.png',
      stream: { type: 'live', title: 'Morning sketches', viewersCount: 900, game: { displayName: 'Art', slug: 'art' } } }
    return route.fulfill({ headers, json: { data: /query TallyChannel\b/.test(query) ? { user } : {} } })
  })
  await page.goto('/#/live/studio')
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  await expect.poll(() => topics.size).toBe(2)
  return {
    /** Minutes go by without a word, and Tally opens a new line. */
    quiet: async (minutes: number) => {
      topics.clear()
      await page.clock.fastForward(minutes * 60_000)
      await soon(page, () => topics.size).toBe(2)
    },
    announce: (news: object) => topics.get('raid.42')!(news),
    stream: (type: 'stream-up' | 'stream-down') => topics.get('video-playback-by-id.42')!({ type, server_time: 1 }),
    /** The list ends, and so does the video at its last second, here or in the floating window. */
    end: async (stage = page) => {
      await twitch(page, 'ends')
      await expect.poll(async () => {
        await stage.locator('.main-video').evaluate((v: HTMLVideoElement) => { if (v.readyState) v.currentTime = 23.7 })
        return over(stage).count()
      }, { timeout: 15_000 }).toBeGreaterThan(0)
    },
  }
}
/** What Twitch's servers do with the stream. */
const twitch = (page: Page, state: 'ends' | 'gone' | 'refuses' | 'back') => page.evaluate(state => Object.assign(window, {
  broadcastEnded: state === 'ends', playlistGone: state === 'gone',
  playlistStatus: { ends: undefined, gone: 404, refuses: 403, back: undefined }[state],
}), state)
const video = (page: Page) => page.locator('.player video.main-video')
const plays = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.paused && v.currentTime > 0)
const over = (page: Page) => page.getByText(/^(Channel is offline|Stream ended)$/).filter({ visible: true })
/** Each look for the stream takes the offline page away. Wait for one that has not been here before. */
const offlineAgain = async (page: Page) => {
  const hero = page.locator('.offline-hero:not([data-seen])')
  await expect(hero).toBeVisible({ timeout: 15_000 })
  await hero.evaluate(node => node.setAttribute('data-seen', ''))
}
const lookups = (page: Page) => page.evaluate(() => Reflect.get(window, 'playbackLookups') as string[])
const card = (page: Page) => page.getByRole('region', { name: 'Raid' })
const ready = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.readyState >= 2)
/** Look every second of the page's own clock, which has to be installed. */
const soon = <T>(page: Page, look: () => T | Promise<T>) => expect.poll(async () => {
  await page.clock.fastForward(1000)
  return look()
}, { timeout: 15_000 })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('a raid says where it goes, and only Go takes anybody along', async ({ page }) => {
  const { announce } = await watch(page)
  announce(raid('one'))
  await expect(card(page).getByRole('status')).toContainText('Raiding Lake')
  await expect(card(page)).toContainText('Evening at the water')
  await expect(card(page)).toContainText('Art · 11.4K watching')
  const shown = await card(page).elementHandle()
  for (let i = 0; i < 3; i++) announce(raid('one'))
  announce(raid('one', 'raid_go_v2'))
  await page.waitForTimeout(1500)
  expect(await shown?.evaluate(node => node.isConnected)).toBe(true)
  expect(await lookups(page)).toEqual(['studio'])
  expect(await plays(page)).toBe(true)
  await card(page).getByRole('button', { name: 'Stay' }).click()
  await expect(card(page)).toHaveCount(0)
  announce(raid('one'))
  await page.waitForTimeout(300)
  await expect(card(page)).toHaveCount(0)
  announce(raid('two'))
  await card(page).getByRole('link', { name: 'Go to Lake' }).click()
  await expect(page).toHaveURL(/#\/live\/lake$/)
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  expect(await lookups(page)).toEqual(['studio', 'lake'])
  await expect(card(page)).toHaveCount(0)
})

test('the card goes with a raid that is called off, and with the setting', async ({ page }) => {
  const { announce } = await watch(page)
  announce(raid('one'))
  await expect(card(page)).toBeVisible()
  announce({ type: 'raid_cancel_v2', raid: { id: 'one' } })
  await expect(card(page)).toHaveCount(0)
  announce(raid('two'))
  await expect(card(page)).toBeVisible()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('switch', { name: 'Show raids' }).click()
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
  expect(await plays(page)).toBe(true)
})

test('after the end the raid stands first, also for who stayed', async ({ page }) => {
  const { announce, end } = await watch(page)
  announce(raid('one'))
  await card(page).getByRole('button', { name: 'Stay' }).click()
  await end()
  await expect(page.locator('.offline-hero > .raid + .offline-feature')).toBeVisible()
  await expect(card(page).getByRole('button', { name: 'Stay' })).toHaveCount(0)
  await expect(card(page).getByRole('link', { name: 'Go to Lake' })).toHaveAttribute('href', '#/live/lake')
  await expect(button(page, 'Retry')).toBeVisible()
})

test('the offline page comes without a word from the player first', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    const said: (string | null)[] = []
    Object.assign(window, { channelPage: true, playlistGone: true, playlistStatus: 404, said })
    const look = () => {
      const words = document.querySelector('.player-message')
      if (words?.checkVisibility()) said.push(words.textContent)
      requestAnimationFrame(look)
    }
    look()
  })
  await page.goto('/#/live/studio')
  await expect(page.locator('.offline-hero')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'said'))).toEqual([])
})

test('a stream that comes back plays again by itself, also when its list comes late, and a refusal is asked once', async ({ page }) => {
  await page.clock.install()
  const { end, stream, quiet } = await watch(page)
  const looks = async (after: number, count: number) => {
    // What Twitch says takes a moment to arrive.
    await page.waitForTimeout(200)
    await page.clock.fastForward(after * 1000)
    await expect.poll(async () => (await lookups(page)).length).toBe(count)
  }
  await end()
  await offlineAgain(page)
  await twitch(page, 'gone')
  stream('stream-up')
  for (const [i, seconds] of [3, 6, 12, 24].entries()) {
    await looks(seconds, i + 2)
    await offlineAgain(page)
  }
  await quiet(5)
  expect(await lookups(page)).toHaveLength(5)
  stream('stream-down')
  stream('stream-up')
  await looks(3, 6)
  await offlineAgain(page)
  await twitch(page, 'back')
  await looks(6, 7)
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  await expect(over(page)).toHaveCount(0)

  await end()
  await twitch(page, 'refuses')
  stream('stream-up')
  await looks(3, 8)
  await expect(page.getByText('Stream unavailable')).toBeVisible()
  await quiet(5)
  expect(await lookups(page)).toHaveLength(8)
  // The player cannot tell a refusal from the end of a stream. Twitch says which it is.
  stream('stream-down')
  await expect(page.getByText('Channel is offline')).toBeVisible()
  await twitch(page, 'back')
  stream('stream-up')
  await looks(3, 9)
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
})

test('a stream that comes back plays again in the mini player too', async ({ page }) => {
  const { end, stream } = await watch(page)
  await page.evaluate(() => { location.hash = '#/library' })
  const mini = page.getByRole('complementary', { name: 'Mini player' })
  await expect(mini).toBeVisible()
  await end()
  await expect(mini.getByText('Stream ended')).toBeVisible()
  await twitch(page, 'back')
  stream('stream-up')
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  await expect(mini).toBeVisible()
  expect(await lookups(page)).toHaveLength(2)
})

test('what was paused comes back paused, also when its list comes late, and Retry plays it', async ({ page }) => {
  await page.clock.install()
  const { stream } = await watch(page)
  for (const byHand of [true, false]) {
    await video(page).evaluate((v: HTMLVideoElement) => v.pause())
    await twitch(page, 'gone')
    await offlineAgain(page)
    if (!byHand) {
      stream('stream-up')
      await page.waitForTimeout(200)
      await page.clock.fastForward(3000)
      await offlineAgain(page)
    }
    await twitch(page, 'back')
    if (byHand) await button(page, 'Retry').click()
    await soon(page, () => ready(page)).toBe(true)
    await page.waitForTimeout(300)
    expect(await plays(page)).toBe(byHand)
  }
})

test('the sleep timer outlives the end of a stream, and what comes back after it stays paused until somebody asks', async ({ page }) => {
  await page.clock.install()
  const { end, stream, quiet } = await watch(page)
  const timer = page.getByLabel('Sleep timer', { exact: true })
  const settings = async () => {
    await page.locator('.player').hover()
    await button(page, 'Player settings').click()
    await button(page, 'Advanced').click()
  }
  const comesBack = async () => {
    await twitch(page, 'back')
    stream('stream-up')
    await soon(page, () => ready(page)).toBe(true)
    await page.waitForTimeout(300)
  }
  await settings()
  await timer.selectOption('15')
  await page.keyboard.press('Escape')
  await end()
  await comesBack()
  expect(await plays(page)).toBe(true)
  await settings()
  await expect(timer).toHaveValue('15')
  await page.keyboard.press('Escape')
  await end()
  await quiet(480)
  await comesBack()
  expect(await plays(page)).toBe(false)
  await expect(page.getByText('Sleep timer paused playback')).toBeVisible()
  await settings()
  await expect(timer).toHaveValue('0')
  await timer.selectOption('15')
  await page.keyboard.press('Escape')
  await video(page).evaluate((v: HTMLVideoElement) => v.play())
  await end()
  await quiet(480)
  await twitch(page, 'back')
  await button(page, 'Retry').click()
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  await page.waitForTimeout(300)
  expect(await plays(page)).toBe(true)
})

test('fullscreen stays through the end of a stream, and behind it stands the offline page', async ({ page }) => {
  await choose(page, { chat: { fullscreenChat: true } })
  const { announce, end, stream } = await watch(page)
  const full = () => page.evaluate(() => !!document.fullscreenElement)
  await video(page).hover()
  await button(page, 'Fullscreen').click()
  await expect.poll(full).toBe(true)
  announce(raid('one'))
  // The shade of the controls ends below the card.
  expect(await page.locator('.controls').evaluate(node => getComputedStyle(node, '::before').top)).toBe('0px')
  await card(page).getByRole('button', { name: 'Stay' }).click()
  await end()
  await expect(page.locator('.player').getByText('Stream ended')).toBeVisible()
  await expect(button(page, 'Retry')).toBeVisible()
  await expect(card(page).getByRole('link', { name: 'Go to Lake' })).toBeVisible()
  await expect(card(page).getByRole('button', { name: 'Stay' })).toHaveCount(0)
  await twitch(page, 'back')
  stream('stream-up')
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  await expect(card(page)).toHaveCount(0)
  expect(await full()).toBe(true)
  await end()
  await page.evaluate(() => document.exitFullscreen())
  await expect(page.locator('.offline-hero')).toBeVisible()
  await expect(page.locator('.player')).toBeHidden()
})

for (const [name, label] of [['fullscreen', 'Fullscreen'], ['the small window', 'Picture in picture']] as const) {
  test('Go takes ' + name + ' along', async ({ page }) => {
    const { announce } = await watch(page)
    // A video that has left the page can still have its window, black.
    const kept = () => page.evaluate(() => !!(document.fullscreenElement ?? document.pictureInPictureElement)?.isConnected)
    await video(page).hover()
    await button(page, label).click()
    await expect.poll(kept).toBe(true)
    announce(raid('one'))
    await card(page).getByRole('link', { name: 'Go to Lake' }).click()
    await expect.poll(() => lookups(page)).toEqual(['studio', 'lake'])
    await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
    expect(await kept()).toBe(true)
  })
}

test('native PiP stays through the end of a stream, and Go takes it along', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native video PiP requires Chromium in this suite')
  await choose(page, { overScreen: { enabled: true } })
  const { announce, end, stream } = await watch(page, 'build')
  await video(page).hover()
  await button(page, 'Picture in picture').click()
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.className)).toBe('pip-mirror')
  expect(page.context().pages()).toHaveLength(1)
  await end(page)
  await twitch(page, 'back')
  stream('stream-up')
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  announce(raid('one'))
  await card(page).getByRole('link', { name: 'Go to Lake' }).click()
  await expect(page).toHaveURL(/\/lake$/)
  await expect.poll(() => lookups(page)).toEqual(['studio', 'studio', 'lake'])
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.className)).toBe('pip-mirror')
})

test('the card leaves out hidden viewer counts and is read in the light theme', async ({ page }) => {
  await choose(page, { light: true, feed: { hideCounts: true } })
  const { announce } = await watch(page)
  announce(raid('one'))
  await expect(card(page).locator('small')).toHaveText('Art')
  await expect(card(page)).toHaveCSS('color-scheme', 'light')
  // The dots of a long title stand at its own end, also in Arabic.
  await expect(card(page).locator('[dir=auto]')).toHaveText('Evening at the water')
  // The mouse pointer goes with the controls, except over what can be read.
  const box = (await card(page).boundingBox())!
  await page.mouse.move(box.x + 100, box.y + 20)
  await page.mouse.move(box.x + 104, box.y + 22)
  const quiet = page.locator('.controls[data-quiet]')
  await expect(quiet).toHaveCount(0)
  await expect(quiet).toHaveCount(1, { timeout: 6000 })
  expect(await card(page).evaluate(node => getComputedStyle(node).cursor)).toBe('auto')
})

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('the card leaves Play and Reconnecting free', async ({ page }) => {
    const { announce } = await watch(page)
    announce(raid('one'))
    const play = page.locator('.player > .center-play')
    await video(page).evaluate((v: HTMLVideoElement) => v.pause())
    await expect(play).toBeHidden()
    await page.locator('.player .control-row').getByRole('button', { name: 'Play', exact: true }).tap()
    await expect.poll(() => plays(page)).toBe(true)
    await page.evaluate(() => Reflect.set(window, 'noConnection', true))
    await video(page).evaluate(v => v.dispatchEvent(new Event('error')))
    const words = page.locator('.player > .speed-boost-pill')
    await expect(words).toHaveText('Reconnecting')
    await expect(card(page)).toBeVisible()
    const [over, under] = [(await words.boundingBox())!, (await card(page).boundingBox())!]
    expect(over.y + over.height).toBeLessThanOrEqual(under.y)
    await card(page).getByRole('button', { name: 'Stay' }).click()
    await page.evaluate(() => { Reflect.set(window, 'noConnection', false); window.dispatchEvent(new Event('online')) })
    await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
    await video(page).evaluate((v: HTMLVideoElement) => v.pause())
    await expect(play).toBeVisible()
  })
})
