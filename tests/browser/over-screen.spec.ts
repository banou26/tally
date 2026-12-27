import { expect, test, type Page } from '@playwright/test'
import { button, open, writes } from './chat-fixture'
import { choose } from './fixture'

const overlay = (page: Page) => page.locator('.player > .over-screen')
const messages = (page: Page) => overlay(page).locator('.screen-message')
const settings = (page: Page) => page.getByRole('dialog', { name: 'Over-screen messages', exact: true })
/** Messages and controls stay until the test moves the clock, however long a slow machine takes to look at them.
 * The picture has to run before, since it could not start any more. */
const stopClock = async (page: Page) => {
  await expect.poll(() => page.locator('.main-video').evaluate((video: HTMLVideoElement) =>
    !video.paused && !video.seeking && video.readyState >= 3)).toBe(true)
  // With a date that stands still the clock stops right there. Otherwise it could only jump ahead.
  const now = await page.evaluate(() => Date.now())
  await page.clock.setFixedTime(now)
  await page.clock.pauseAt(now)
}
const configure = async (page: Page) => {
  await page.locator('video.main-video').hover()
  await button(page, 'Player settings').click()
  await button(page, 'Over-screen messages').click()
  await expect(settings(page)).toBeVisible()
}

test('theater chat stays inside the decoded picture and the timeline touches it across both kinds of black bars', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { push } = await open(page)
  await button(page, 'Over-screen chat messages').click()
  const video = page.locator('.main-video')
  await video.hover()
  await button(page, 'Theater mode').click()
  await expect(page.locator('.watch.theater')).toBeVisible()
  const measure = () => video.evaluate((v: HTMLVideoElement) => {
    const frame = v.getBoundingClientRect()
    const k = Math.min(frame.width / v.videoWidth, frame.height / v.videoHeight)
    const x = (frame.width - v.videoWidth * k) / 2
    const y = (frame.height - v.videoHeight * k) / 2
    const image = { left: frame.left + x, right: frame.right - x, top: frame.top + y, bottom: frame.bottom - y }
    const stage = v.parentElement!.querySelector('.over-screen')!.getBoundingClientRect()
    const track = v.parentElement!.querySelector('.seek-track')!.getBoundingClientRect()
    const contained = [...v.parentElement!.querySelectorAll('.screen-message')].every(el => {
      const box = el.getBoundingClientRect()
      return box.left >= image.left - 1 && box.right <= image.right + 1 && box.top >= image.top - 1 && box.bottom <= image.bottom + 1
    })
    return { vertical: frame.top + y > 10, horizontal: x > 10, contained,
      gap: Math.abs(track.bottom - 2 - image.bottom),
      miss: Math.max(Math.abs(stage.left - image.left), Math.abs(stage.right - image.right),
        Math.abs(stage.top - image.top), Math.abs(stage.bottom - image.bottom)),
    }
  })
  for (const [width, height] of [[1250, 1190], [1880, 660]] as const) {
    await page.setViewportSize({ width, height })
    await video.hover()
    await expect(page.locator('.controls')).toHaveCSS('opacity', '1')
    push('@id=screen' + width + ';user-id=8 :artist!s PRIVMSG #lake :Testing the picture ' + width)
    await expect(messages(page).last()).toContainText(String(width))
    await expect.poll(async () => (await measure()).miss).toBeLessThan(1)
    const size = await measure()
    expect(width === 1250 ? size.vertical : size.horizontal).toBe(true)
    expect(size.gap).toBeLessThan(1)
    expect(size.contained).toBe(true)
  }
})

test('small side bars clear the chat edge without cropping the video or shifting its messages', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 920 })
  await open(page)
  await button(page, 'Over-screen chat messages').click()
  const video = page.locator('.main-video')
  await expect(video).toHaveJSProperty('paused', false)
  // Reproduce the pictured ten-pixel gutter on each side using the real height cap.
  const height = await video.evaluate((v: HTMLVideoElement) => {
    const frame = v.getBoundingClientRect()
    const cap = parseFloat(getComputedStyle(v.parentElement!).maxHeight)
    return innerHeight - cap + (frame.width - 20) * v.videoHeight / v.videoWidth + 2
  })
  await page.setViewportSize({ width: 1440, height: Math.round(height) })
  for (const left of [false, true]) {
    if (left) {
      await button(page, 'Chat settings').click()
      await page.getByLabel('Chat on the left').check()
      await page.keyboard.press('Escape')
    }
    await expect.poll(() => video.evaluate((v: HTMLVideoElement, left) => {
      const chat = document.querySelector('.watch > aside.chat')!.getBoundingClientRect()
      const screen = v.parentElement!.querySelector('.over-screen')!.getBoundingClientRect()
      const box = v.getBoundingClientRect()
      const width = box.height * v.videoWidth / v.videoHeight
      return {
        size: Math.abs(screen.width - width) < 1 && Math.abs(box.width - width - 20) < 2,
        attached: Math.abs(left ? screen.left - chat.right : screen.right - chat.left) < 1,
        position: getComputedStyle(v).objectPosition, fit: getComputedStyle(v).objectFit,
      }
    }, left), { timeout: 1500 }).toEqual({
      size: true, attached: true, position: left ? '0% 50%' : '100% 50%', fit: 'contain',
    })
  }
  await button(page, 'Hide chat').click()
  await expect(video).toHaveCSS('object-position', '50% 50%')
})

test('over-screen chat projects only new, visible messages and removes them on moderation or pause', async ({ page }) => {
  const { push, draft, log } = await open(page)
  const video = page.locator('.main-video')
  // Chat goes on during a pause only if the picture stands at the live point.
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(2)
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 21.6 })
  await page.route('https://static-cdn.jtvnw.net/emoticons/**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30"><circle cx="15" cy="15" r="12"/></svg>',
  }))
  await draft.fill('Unsent draft')
  await expect(overlay(page)).toHaveCount(0)
  await button(page, 'Over-screen chat messages').click()
  await expect(overlay(page)).toHaveAttribute('aria-hidden', 'true')
  await expect(messages(page)).toHaveCount(0)
  await button(page, 'Hide chat').click()
  push('@id=next;user-id=8;display-name=Sky;emotes=25:3-7 :sky!s PRIVMSG #lake :Hi Kappa ||spoiler text||')
  const first = messages(page).first()
  await expect(first).toContainText('Sky')
  await expect(first).toContainText('[spoiler]')
  await expect(first).not.toContainText('spoiler text')
  await expect(first.getByAltText('Kappa')).toHaveCount(1)
  await expect(overlay(page)).toHaveCSS('pointer-events', 'none')
  await expect(first.locator('a,button,[tabindex]')).toHaveCount(0)
  push('@target-msg-id=next :tmi.twitch.tv CLEARMSG #lake :Gone')
  await expect(messages(page)).toHaveCount(0)
  push('@id=now;user-id=8 :sky!s PRIVMSG #lake :Wow!')
  await expect(first).toHaveAttribute('data-effect', 'pop')
  push('@target-user-id=8 :tmi.twitch.tv CLEARCHAT #lake :sky')
  await expect(messages(page)).toHaveCount(0)
  push('@id=hey;user-id=10 :fern!f PRIVMSG #lake :Still here?')
  await expect(first).toHaveAttribute('data-effect', 'bounce')
  await video.evaluate((v: HTMLVideoElement) => v.pause())
  await expect(messages(page)).toHaveCount(0)
  await button(page, 'Show chat').click()
  push('@id=later;user-id=11 :river!r PRIVMSG #lake :While paused')
  await expect(log).toContainText('While paused')
  await video.evaluate((v: HTMLVideoElement) => v.play())
  await expect(messages(page)).toHaveCount(0)
  await expect(draft).toHaveValue('Unsent draft')
  await button(page, 'Over-screen chat messages').click()
  await expect(overlay(page)).toHaveCount(0)
  expect(await writes(page)).toEqual([])
})

test('the mini player keeps the same moderated over-screen chat, connection and draft', async ({ page }) => {
  await choose(page, { overScreen: { textAnimation: 'none', hideViewerMentions: true, displayTimeMode: 'manual', displayTimeSec: 15 } })
  const { push, log, draft, joins } = await open(page, { blocked: ['cedar'] })
  await draft.fill('Keep this draft')
  await button(page, 'Over-screen chat messages').click()
  push('@id=before;user-id=10 :fern!f PRIVMSG #lake :Already here')
  await expect(messages(page)).toContainText('Already here')
  const original = await messages(page).elementHandle()
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect(page.locator('.watch.mini .screen-message')).toBeVisible()
  await expect(log).toBeHidden()
  expect(await original!.evaluate(node => node.isConnected)).toBe(true)
  push('@target-msg-id=before :tmi.twitch.tv CLEARMSG #lake :Gone')
  await expect(messages(page)).toHaveCount(0)
  push('@id=blocked;user-id=12 :cedar!c PRIVMSG #lake :Hidden')
  push('@id=another;user-id=10 :fern!f PRIVMSG #lake :Hey @river')
  push('@id=docked;user-id=10 :fern!f PRIVMSG #lake :Hey @lake')
  await expect(messages(page)).toHaveText(['fernHey @lake'])
  await button(page, 'Return to channel').click()
  await expect(log).toContainText('Hey @river')
  await expect(messages(page)).toHaveCount(1)
  await expect(draft).toHaveValue('Keep this draft')
  await page.locator('.player').press('i')
  await expect(page.locator('.watch.mini .screen-message')).toBeVisible()
  await button(page, 'Pause').click()
  await expect(messages(page)).toHaveCount(0)
  await button(page, 'Close mini player').click()
  await expect(overlay(page)).toHaveCount(0)
  await expect(page.locator('aside.chat')).toHaveCount(0)
  expect(joins()).toBe(1)
  expect(await writes(page)).toEqual([])
})

test('mini messages fit the picture above the controls and the phone title after a resize', async ({ page }) => {
  await choose(page, { overScreen: { verticalPosition: 'bottom', textAnimation: 'none', keepClearOfSubtitles: false,
    displayTimeMode: 'manual', displayTimeSec: 15 } })
  const { push } = await open(page)
  const video = page.locator('.main-video')
  await button(page, 'Over-screen chat messages').click()
  await page.locator('.player').press('i')
  await expect(page.locator('.watch.mini')).toBeVisible()
  push('@id=small;user-id=8;display-name=Sky :sky!s PRIVMSG #lake :Good morning')
  await expect(messages(page)).toBeVisible()
  const fits = async (bottom: string) => {
    const box = (await video.boundingBox())!
    const limit = (await page.locator(bottom).boundingBox())!
    const line = await messages(page).boundingBox()
    return line && line.x >= box.x && line.x + line.width <= box.x + box.width + 1 &&
      line.y >= box.y && line.y + line.height <= limit.y
  }
  await expect.poll(() => fits('.watch.mini .volume-control')).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => fits('.dock-title')).toBe(true)
  await expect(messages(page)).toBeVisible()
  await button(page, 'Return to channel').click()
  await expect(messages(page)).toHaveCount(1)
})

test('picture in picture carries the same live player, moderated overlay and draft through a hidden tab', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Document Picture-in-Picture needs desktop Chromium')
  const { push, draft } = await open(page)
  await draft.fill('Keep in the original tab')
  await button(page, 'Over-screen chat messages').click()
  const movie = page.locator('video.main-video')
  const before = await movie.evaluate((video: HTMLVideoElement) => {
    Reflect.set(window, 'sameMovie', video)
    return video.currentTime
  })
  await movie.hover()
  const [pip] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 3600 }),
    button(page, 'Picture in picture').click(),
  ])
  try {
    await expect(pip.locator('.player video.main-video')).toBeVisible()
    await expect(overlay(pip)).toHaveCSS('position', 'absolute', { timeout: 1500 })
    await expect(pip.locator('.player .watch-actions')).toBeHidden()
    await expect(pip.locator('.chat, .compose')).toHaveCount(0)
    await expect(button(page, 'Return video to tab')).toBeVisible()
    const visible = (hidden: boolean) => page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    await visible(true)
    push('@id=pipmsg;user-id=8 :artist!s PRIVMSG #lake :Here in the window')
    await expect(messages(pip)).toHaveCount(1)
    await expect(messages(pip).first()).toContainText('Here in the window')
    await expect(messages(pip).first()).toBeInViewport()
    push('@target-msg-id=pipmsg :tmi.twitch.tv CLEARMSG #lake :Gone')
    await expect(messages(pip)).toHaveCount(0)
    await expect.poll(() => pip.locator('.main-video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(before + .3)
    await pip.locator('.main-video').hover()
    await button(pip, 'Pause').click()
    await expect(pip.locator('.main-video')).toHaveJSProperty('paused', true)
    await button(pip, 'Play').click()
    // The window stays while the stream is lost.
    await pip.locator('.main-video').evaluate((v: HTMLVideoElement) => { v.dispatchEvent(new Event('error')) })
    await expect(pip.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible()
    await expect.poll(() => pip.locator('.main-video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.paused)).toBe(true)
    await visible(false)
    await button(page, 'Return video to tab').click()
    await expect.poll(() => pip.isClosed()).toBe(true)
    await expect(movie).toHaveJSProperty('paused', false)
    expect(await movie.evaluate(node => node === Reflect.get(window, 'sameMovie'))).toBe(true)
    await expect(draft).toHaveValue('Keep in the original tab')
    push('@id=back;user-id=8 :artist!s PRIVMSG #lake :Back here')
    await expect(messages(page)).toContainText('Back here')
    expect(await writes(page)).toEqual([])
    // The stream came back in the window, which has no full screen. The page still has one.
    await movie.evaluate(node => node.addEventListener('pause', () => Reflect.set(window, 'paused', true)))
    await movie.dblclick()
    await expect(button(page, 'Exit fullscreen')).toHaveCount(1)
    expect(await page.evaluate(() => Reflect.has(window, 'paused'))).toBe(false)
  } finally { if (!pip.isClosed()) await pip.close() }
})

test('a declined document window still allows ordinary video PiP with chat kept on the page', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native PiP requires Chromium in this suite')
  await page.addInitScript(() => {
    Object.defineProperty(window, 'documentPictureInPicture', {
      value: { requestWindow: async () => { throw new DOMException('Declined', 'NotAllowedError') } },
    })
  })
  await open(page)
  await button(page, 'Over-screen chat messages').click()
  await button(page, 'Picture in picture').click()
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.className)).toBe('main-video')
  await expect(overlay(page)).toBeVisible()
  await page.evaluate(() => document.exitPictureInPicture())
})

test('the floating chat window goes on with the next channel and its chat, and returns to that page', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Document Picture-in-Picture needs desktop Chromium')
  const { push } = await open(page)
  const controls = () => page.locator('.player > video').evaluateAll(videos =>
    videos.map(video => ['play', 'muted', 'volume'].filter(key => Object.hasOwn(video, key))))
  const before = await controls()
  expect(before).toHaveLength(2)
  await button(page, 'Over-screen chat messages').click()
  const [pip] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 4500 }),
    button(page, 'Picture in picture').click(),
  ])
  try {
    push('@id=lake;user-id=8 :artist!s PRIVMSG #lake :From the lake')
    await expect(messages(pip)).toContainText('From the lake')
    await page.evaluate(() => { location.hash = '#/live/studio' })
    await expect(messages(pip)).toHaveCount(0)
    await expect(pip.locator('.main-video')).toHaveJSProperty('paused', false)
    let id = 0
    await expect.poll(() => {
      push('@id=studio' + ++id + ';user-id=8 :artist!s PRIVMSG #studio :From the studio')
      return messages(pip).count()
    }).toBeGreaterThan(0)
    await expect(messages(pip).first()).toContainText('From the studio')
    await page.locator('.picture-return').click()
    await expect.poll(() => pip.isClosed()).toBe(true)
    await expect(page.locator('.main-video')).toHaveCount(1)
    await expect(page.locator('.picture-return')).toHaveCount(0)
    await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
    expect(await controls()).toEqual(before)
  } finally { if (!pip.isClosed()) await pip.close() }
})

test('opening picture in picture from fullscreen leaves the composer on the page', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Document Picture-in-Picture needs desktop Chromium')
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.name))
  const { draft, push } = await open(page)
  await draft.fill('An unsent draft')
  await button(page, 'Over-screen chat messages').click()
  await button(page, 'Fullscreen').click()
  await button(page, 'Show fullscreen chat').click()
  await expect(page.locator('.player .chat')).toBeVisible()
  const [pip] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 4500 }),
    button(page, 'Picture in picture').click(),
  ])
  try {
    await expect(pip.locator('.main-video')).toBeVisible()
    await expect(pip.locator('aside.chat, .compose')).toHaveCount(0)
    await expect(draft).toHaveValue('An unsent draft')
    push('@id=hello;user-id=8 :artist!s PRIVMSG #lake :From fullscreen')
    await expect(messages(pip)).toContainText('From fullscreen')
    await pip.locator('.player').press('k')
    await expect(pip.locator('.main-video')).toHaveJSProperty('paused', true)
    await pip.locator('.player').press('k')
    await expect(pip.locator('.main-video')).toHaveJSProperty('paused', false)
  } finally { if (!pip.isClosed()) await pip.close() }
  await expect(page.locator('.player video.main-video')).toHaveJSProperty('paused', false)
  await expect(draft).toHaveValue('An unsent draft')
  expect(errors).toEqual([])
})

test('over-screen identity badges use the chat roles without adding an avatar or a placeholder', async ({ page }) => {
  const { push } = await open(page)
  await configure(page)
  const dialog = settings(page)
  const badges = dialog.getByRole('switch', { name: 'Show identity badges' })
  await expect(badges).toHaveAttribute('aria-checked', 'true')
  await button(page, 'Preview messages').click()
  const sample = dialog.locator('.screen-message')
  await expect(sample.locator('.chat-badge')).toBeVisible()
  await expect(sample.locator('.avatar')).toHaveCount(0)
  await badges.click()
  await expect(sample.locator('.chat-badge')).toHaveCount(0)
  await badges.click()
  await dialog.getByRole('switch', { name: 'Enable over-screen messages' }).click()
  await dialog.getByRole('button', { name: 'Close' }).click()
  push('@id=moderator;badges=moderator/1,subscriber/2;badge-info=subscriber/5 :oak!o PRIVMSG #lake :Hello everyone!')
  const row = messages(page).filter({ hasText: 'Hello everyone!' })
  await expect(row.locator('.chat-badge')).toHaveCount(2)
  await expect(row.locator('.chat-badge').first()).toHaveAttribute('aria-label', 'Moderator')
  await expect(row.locator('.chat-badge').last()).toHaveAttribute('aria-label', 'Subscriber (5 months)')
  push('@id=viewer :birch!b PRIVMSG #lake :No badge')
  await expect(messages(page).filter({ hasText: 'No badge' })).toBeVisible()
  await expect(overlay(page).locator('.avatar')).toHaveCount(0)
  await expect(overlay(page).locator('.chat-badge')).toHaveCount(2)
  expect(await writes(page)).toEqual([])
})

test('the message area is a percentage of the picture, anchored above subtitles or at the top', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { push } = await open(page)
  await configure(page)
  const dialog = settings(page)
  const area = dialog.getByLabel('Maximum message area')
  await expect(area).toHaveValue('100')
  await area.fill('30')
  await expect(area).toHaveAttribute('aria-valuetext', '30%')
  await button(page, 'Preview messages').click()
  const extent = () => {
    const stage = document.querySelector('.over-screen')!
    const box = stage.getBoundingClientRect()
    const lanes = stage.querySelector('.screen-lanes')!.getBoundingClientRect()
    return {
      percent: Math.round(lanes.height / box.height * 100),
      bottom: Math.round((box.bottom - lanes.bottom) / box.height * 100),
      top: Math.round((lanes.top - box.top) / box.height * 100),
    }
  }
  await expect(dialog.locator('.screen-message').first()).toBeVisible()
  const preview = await page.evaluate(extent)
  expect(preview.percent).toBe(30)
  expect(preview.top).toBeLessThan(10)
  await dialog.getByRole('button', { name: 'Bottom' }).click()
  await dialog.getByRole('switch', { name: 'Enable over-screen messages' }).click()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await page.mouse.move(10, 10)
  await expect(overlay(page)).toBeVisible()
  await expect.poll(() => page.evaluate(extent)).toMatchObject({ percent: 30, bottom: 25 })
  for (let i = 0; i < 12; i++) push('@id=area' + i + ';user-id=10 :fern!f PRIVMSG #lake :Hello ' + i)
  await expect(messages(page).first()).toBeVisible()
  expect(await overlay(page).evaluate(el => {
    const frame = el.getBoundingClientRect()
    return [...el.querySelectorAll('.screen-message')].every(line => {
      const rect = line.getBoundingClientRect()
      return rect.top >= frame.top + .45 * frame.height - 1 && rect.bottom <= frame.top + .75 * frame.height + 1
    })
  })).toBe(true)
  await page.reload()
  await expect(overlay(page)).toBeVisible()
  await expect.poll(() => page.evaluate(extent)).toMatchObject({ percent: 30, bottom: 25 })
  await configure(page)
  await button(page, 'Reset to defaults').click()
  await expect(area).toHaveValue('100')
})

test('customization has an independent sample preview, persists choices and resets without storing messages', async ({ page }) => {
  await page.clock.install()
  const { push } = await open(page)
  await configure(page)
  const dialog = settings(page)
  const enable = dialog.getByRole('switch', { name: 'Enable over-screen messages' })
  await expect(enable).toHaveAttribute('aria-checked', 'false')
  await button(page, 'Preview messages').click()
  await expect(dialog.locator('.screen-message').first()).toBeVisible()
  await expect(overlay(page)).toHaveCount(0)
  await expect(enable).toHaveAttribute('aria-checked', 'false')
  await button(page, 'Stop preview').click()
  await enable.click()
  await dialog.getByLabel('Overlay font').selectOption('mono')
  await dialog.getByLabel('Font size', { exact: true }).fill('32')
  await dialog.getByLabel('Overlay opacity').fill('0.7')
  await dialog.getByRole('switch', { name: 'Show identity badges' }).click()
  await dialog.getByRole('switch', { name: 'Show usernames' }).click()
  await dialog.getByLabel('Text animation', { exact: true }).selectOption('shake')
  await dialog.getByLabel('Emoji-only animation', { exact: true }).selectOption('shatter')
  await dialog.getByLabel('Questions', { exact: true }).selectOption('none')
  await dialog.getByRole('button', { name: 'Manual' }).click()
  await dialog.getByLabel('Display duration').fill('2')
  await dialog.getByRole('button', { name: 'Bottom' }).click()
  await dialog.getByRole('button', { name: 'Right' }).click()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(button(page, 'Player settings')).toBeFocused()
  await stopClock(page)
  push('@id=wave;user-id=10;badges=vip/1 :fern!f PRIVMSG #lake :hello world')
  const first = messages(page).first()
  await expect(first).toHaveText('hello world')
  await expect(first).toHaveCSS('font-size', '32px')
  await expect(first).toHaveCSS('opacity', '0.7')
  await expect(first).toHaveAttribute('data-effect', 'shake')
  await expect(first.locator('.avatar, .chat-badge')).toHaveCount(0)
  await expect(overlay(page)).toHaveAttribute('data-position', 'bottom')
  await expect(overlay(page)).toHaveAttribute('data-align', 'right')
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('tally.prefs') || '{}').overScreen)
  expect(await stored()).toEqual({
    enabled: true, fontFamily: 'mono', fontSizePx: 32, opacity: 0.7, showBadges: false, showAuthor: false,
    textAnimation: 'shake', emojiAnimation: 'shatter', questionAnimation: 'none', displayTimeMode: 'manual',
    displayTimeSec: 2, verticalPosition: 'bottom', horizontalAlign: 'right',
  })
  await page.clock.runFor(2000)
  await expect(messages(page)).toHaveCount(0)
  await page.clock.resume()
  await page.reload()
  await expect(button(page, 'Over-screen chat messages')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Chat settings').click()
  await button(page, 'Customize over-screen messages').click()
  await expect(dialog.getByLabel('Text animation', { exact: true })).toHaveValue('shake')
  await button(page, 'Reset to defaults').click()
  await expect(enable).toHaveAttribute('aria-checked', 'false')
  expect(await stored()).toBeUndefined()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(button(page, 'Chat settings')).toBeFocused()
})

test('transparent backgrounds keep text and emoji readable in previews and over playback', async ({ page }) => {
  const { push } = await open(page)
  await configure(page)
  const dialog = settings(page)
  const background = dialog.getByRole('switch', { name: 'Transparent background' })
  const sample = dialog.locator('.screen-message').first()
  await expect(background).toHaveAttribute('aria-checked', 'false')
  await button(page, 'Preview messages').click()
  await expect(sample).toBeVisible()
  await expect(sample).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await background.click()
  await expect(sample).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(sample).toHaveCSS('box-shadow', 'none')
  await expect(sample).not.toHaveCSS('text-shadow', 'none')
  await dialog.getByLabel('Overlay opacity').fill('0.8')
  await expect(sample).toHaveCSS('opacity', '0.8')
  await dialog.getByRole('switch', { name: 'Enable over-screen messages' }).click()
  await dialog.getByRole('button', { name: 'Close' }).click()
  push('@id=plain;user-id=10 :fern!f PRIVMSG #lake :Good morning')
  push('@id=emoji;user-id=12 :oak!o PRIVMSG #lake :🎉')
  for (const message of [messages(page).filter({ hasText: 'Good morning' }), overlay(page).locator('[data-emoji]')]) {
    await expect(message).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(message).toHaveCSS('box-shadow', 'none')
    await expect(message).toHaveCSS('opacity', '0.8')
  }
  await page.reload()
  await button(page, 'Chat settings').click()
  await button(page, 'Customize over-screen messages').click()
  await expect(background).toHaveAttribute('aria-checked', 'true')
  await button(page, 'Reset to defaults').click()
  await expect(background).toHaveAttribute('aria-checked', 'false')
  await button(page, 'Preview messages').click()
  await expect(sample).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
})

test('all bot messages can be hidden on video without filtering the room or hiding the broadcaster', async ({ page }) => {
  const { push, log } = await open(page)
  await configure(page)
  const dialog = settings(page)
  await dialog.getByRole('switch', { name: 'Enable over-screen messages' }).click()
  await dialog.getByRole('switch', { name: 'Hide bot messages', exact: true }).click()
  await dialog.getByRole('button', { name: 'Close' }).click()
  push('@id=bot :nightbot!n PRIVMSG #lake :Welcome to the stream')
  push('@id=badge;badges=bot-badge/1 :helper!n PRIVMSG #lake :A reminder')
  push('@id=owner;badges=broadcaster/1 :lake!l PRIVMSG #lake :Thanks everyone!')
  await expect(log).toContainText('Welcome to the stream')
  await expect(log).toContainText('A reminder')
  await expect(messages(page)).toHaveCount(1)
  await expect(messages(page)).toContainText('Thanks everyone!')
  await page.reload()
  await configure(page)
  await expect(dialog.getByRole('switch', { name: 'Hide bot messages', exact: true })).toHaveAttribute('aria-checked', 'true')
  await button(page, 'Reset to defaults').click()
  await expect(dialog.getByRole('switch', { name: 'Hide bot messages', exact: true })).toHaveAttribute('aria-checked', 'false')
})

test('room filters, overlay filters and spacing share one IRC connection without backfilling messages', async ({ page }) => {
  await choose(page, {
    overScreen: { enabled: true, hideViewerMentions: true, hideBotReplies: true, maxWords: 3, slowModeMs: 5000 },
    chat: { blocked: 'beluga', hideCommands: true },
  })
  const { push, log } = await open(page)
  // The room fixture can have already posted its two initial messages by the time the picture is ready.
  await button(page, 'Over-screen chat messages').click()
  await button(page, 'Over-screen chat messages').click()
  const post = (id: string, text: string, who = 'fern') => push('@id=' + id + ';user-id=42 :' + who + '!f PRIVMSG #lake :' + text)
  post('hidden', 'Beluga')
  post('long', 'one two three four')
  post('mention', '@sky Hey')
  post('trigger', '!uptime')
  post('bot', 'four hours', 'nightbot')
  post('owner', 'Hi @Lake!')
  post('crowd', 'Too soon')
  await expect(log).toContainText('Too soon')
  await expect(log).not.toContainText('Beluga')
  await expect(log).toContainText('four hours')
  await expect(messages(page)).toHaveCount(1)
  await expect(messages(page)).toContainText('Hi @Lake!')
  push('@target-msg-id=owner :tmi.twitch.tv CLEARMSG #lake :Bye')
  await expect(messages(page)).toHaveCount(0)
  await configure(page)
  await settings(page).getByRole('switch', { name: 'Hide messages mentioning other viewers' }).click()
  await settings(page).getByLabel('Minimum time between messages').fill('0')
  await settings(page).getByRole('button', { name: 'Close' }).click()
  await expect(messages(page)).toHaveCount(0)
  post('new', '@sky Again')
  await expect(messages(page)).toContainText('@sky Again')
  await expect(messages(page)).toHaveCount(1)
})

test('over-screen author names stay whole next to a short message and a badge', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { push } = await open(page)
  await button(page, 'Over-screen chat messages').click()
  const name = 'AnArtistWithALongUsername'
  push('@id=long;user-id=8;display-name=' + name + ';badges=vip/1 :artist!s PRIVMSG #lake :Hi')
  const author = messages(page).locator('.screen-author')
  await expect(author).toHaveText(name)
  for (const width of [1350, 390, 320]) {
    await page.setViewportSize({ width, height: 780 })
    await expect(author).toBeVisible()
    await expect.poll(() => author.evaluate(el => {
      const view = el.closest('.over-screen')!.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 &&
        box.left >= view.left && box.right <= view.right + 1 && box.bottom <= view.bottom
    })).toBe(true)
  }
})

test('emoji bursts pop up in different free spots and disappear without covering text or the subtitle area', async ({ page }) => {
  await page.setViewportSize({ width: 1580, height: 984 })
  const { push } = await open(page)
  await button(page, 'Over-screen chat messages').click()
  push('@id=wave1;user-id=8 :sky!s PRIVMSG #lake :🌻')
  push('@id=wave2;user-id=9 :oak!o PRIVMSG #lake :👏')
  push('@id=wave3;user-id=10 :fern!f PRIVMSG #lake :🌈')
  const emoji = overlay(page).locator('[data-emoji]')
  await expect(emoji).toHaveCount(3)
  const points = await emoji.evaluateAll(items => items.map(node => {
    const el = node as HTMLElement
    return { x: el.offsetLeft, y: el.offsetTop, h: el.offsetHeight, w: el.offsetWidth,
      width: el.parentElement!.clientWidth, height: el.parentElement!.clientHeight, effect: getComputedStyle(el).animationName }
  }))
  expect(new Set(points.map(p => p.x)).size).toBeGreaterThan(1)
  expect(new Set(points.map(p => p.y)).size).toBe(3)
  for (const p of points) {
    expect(p.effect).toBe('screen-burst')
    expect(p.x).toBeGreaterThanOrEqual(0)
    expect(p.x + p.w).toBeLessThanOrEqual(p.width + 1)
    expect(p.y + p.h).toBeLessThanOrEqual(p.height + 1)
    expect(points.every(q => q === p || p.y + p.h <= q.y || q.y + q.h <= p.y)).toBe(true)
  }
  await expect(emoji).toHaveCount(0, { timeout: 4200 })
})

test('emoji effects fall back to readable text when an image fails, and reduced motion keeps messages still', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { push } = await open(page)
  await button(page, 'Over-screen chat messages').click()
  push('@id=feels;user-id=8;emotes=25:0-4 :sky!s PRIVMSG #lake :Kappa 🎉')
  const first = messages(page).first()
  await expect(first).toHaveAttribute('data-effect', 'burst')
  await expect(first).toContainText('Kappa 🎉')
  await expect(first).toHaveCSS('animation-name', 'none')
  await expect(first).toHaveCSS('font-size', '42px')
  await expect(first.locator('img')).toHaveCount(0)
  push('@id=move;user-id=8 :sky!s PRIVMSG #lake :standing still')
  await expect(messages(page).last()).toHaveAttribute('data-effect', 'scroll')
  await expect(messages(page).last()).toHaveCSS('animation-name', 'none')
})

test('a removed message frees its spot without moving the next one while it is being read', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { push } = await open(page)
  await button(page, 'Over-screen chat messages').click()
  const say = (id: string) => push('@id=' + id + ';user-id=8 :sky!s PRIVMSG #lake :' + id)
  say('First')
  say('Second')
  await expect(messages(page)).toHaveCount(2)
  const spot = (text: string) => messages(page).filter({ hasText: text }).evaluate(node => node.getBoundingClientRect().top)
  const a = await spot('First'), b = await spot('Second')
  expect(b).toBeGreaterThan(a)
  push('@target-msg-id=First :tmi.twitch.tv CLEARMSG #lake :Gone')
  await expect(messages(page)).toHaveCount(1)
  expect(await spot('Second')).toBe(b)
  say('Third')
  await expect(messages(page)).toHaveCount(2)
  expect(await spot('Second')).toBe(b)
  expect(await spot('Third')).toBe(a)
})

test('larger text stays visibly larger on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 580 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { push } = await open(page)
  await button(page, 'Over-screen chat messages').click()
  const size = async (id: string) => {
    push('@id=' + id + ';user-id=8 :sky!s PRIVMSG #lake :Hi')
    await expect(messages(page)).toHaveCount(1)
    return messages(page).first().evaluate(node => parseFloat(getComputedStyle(node).fontSize))
  }
  const before = await size('first')
  await configure(page)
  await settings(page).getByLabel('Font size', { exact: true }).fill('52')
  await settings(page).getByRole('button', { name: 'Close' }).click()
  expect(await size('second')).toBeGreaterThan(before + 7)
})

for (const [width, height] of [[1280, 780], [740, 390], [390, 844], [320, 580]] as const) {
  test('fullscreen overlay keeps messages and customization inside their own surfaces at ' + width + 'x' + height, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.clock.install()
    const { push } = await open(page, { mod: true })
    test.skip(!await page.evaluate(() => document.fullscreenEnabled), 'Fullscreen API unavailable')
    await button(page, 'Over-screen chat messages').click()
    await page.locator('.main-video').hover()
    await button(page, 'Fullscreen').click()
    await button(page, 'Show fullscreen chat').click()
    await expect(page.locator('.player .chat')).toBeVisible()
    await stopClock(page)
    await page.locator('.main-video').hover()
    for (let n = 0; n < 24; n++) push('@id=m' + n + ';user-id=10 :sky!s PRIVMSG #lake :Message ' + n)
    await expect(page.getByRole('log')).toContainText('Message 23')
    const layout = () => overlay(page).evaluate(node => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
      const picture = box('.main-video'), header = box('.watch-actions')
      const lines = [...node.querySelectorAll<HTMLElement>('.screen-message')].filter(el => getComputedStyle(el).visibility !== 'hidden')
        .map(el => el.getBoundingClientRect())
      return {
        readable: lines.length > 0 && lines.length < 24 && lines.every((line, i) => (!i || line.top >= lines[i - 1]!.bottom - 1) &&
          line.left >= picture.left && line.right <= picture.right + 1 && line.bottom <= picture.top + picture.height * 0.75 + 1),
        clear: lines.every(line => line.top >= header.bottom),
        tabs: box('[role=tablist]').right <= box('.chat-head-tools').left + 1,
      }
    })
    await expect.poll(layout).toEqual({ readable: true, clear: true, tabs: true })
    await configure(page)
    await button(page, 'Preview messages').click()
    const sample = settings(page).locator('.screen-message').first()
    await expect(sample).toBeVisible()
    expect(await sample.evaluate(node => {
      const preview = node.closest('.over-screen')!.getBoundingClientRect()
      const surface = node.closest('.screen-example')!.getBoundingClientRect()
      const dialog = node.closest('dialog')!
      const point = node.getBoundingClientRect()
      return preview.width >= surface.width - 1 && preview.height >= surface.height - 1 &&
        point.width > 50 && point.height >= 21 && dialog.scrollWidth <= dialog.clientWidth
    })).toBe(true)
    const panel = settings(page)
    await panel.getByRole('button', { name: 'Bottom' }).click()
    await expect(panel.getByRole('button', { name: 'Bottom' })).toHaveAttribute('aria-pressed', 'true')
    await expect(panel.getByRole('button', { name: 'Stop preview' })).toBeInViewport({ ratio: 1 })
    // Verify the next sample at the chosen position.
    await page.clock.runFor(5400)
    await expect(sample).toHaveAttribute('data-effect', 'burst')
    await expect(sample).toBeVisible()
    await expect(panel.locator('.over-screen')).toHaveAttribute('data-position', 'bottom')
    await panel.getByRole('button', { name: 'Close' }).click()
    await expect(panel).toHaveCount(0)
    await expect(page.locator('.player:fullscreen > .chat')).toBeVisible()
  })
}
