import { expect, test, type Page } from '@playwright/test'
import { button, open } from './chat-fixture'
import { androidBack } from './fixture'

const modes = '@followers-only=10;emote-only=1 :tmi.twitch.tv ROOMSTATE #lake'
const reply = '@id=one;reply-parent-msg-id=abc :iris!i PRIVMSG #lake :Topic one'
const tap = (name: string) => (page: Page) => button(page, name).tap()
const hand = async (page: Page) => {
  const phone = await page.context().newCDPSession(page)
  // One by one: on Linux, Input.synthesizeScrollGesture only lands and lifts.
  return (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', ...touchPoints: { x: number, y: number }[]) =>
    phone.send('Input.dispatchTouchEvent', { type, touchPoints })
}
/** The menu of the channel over a chat that can be scrolled, and a finger. */
const menuOverChat = async (page: Page) => {
  const { push, log } = await open(page)
  for (let line = 0; line < 60; line++) push('@id=line' + line + ' :iris!i PRIVMSG #lake :Line ' + line)
  await expect(log).toContainText('Line 59')
  await button(page, 'More channel options').tap()
  const menu = page.locator('.flyout')
  await expect(menu).toBeVisible()
  return { menu, finger: await hand(page) }
}

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  for (const [name, show, shown] of [
    ['a menu', tap('User menu'), '.flyout'],
    ['the search', tap('Search'), '.search-box'],
    ['the settings of the player', tap('Player settings'), '.player-settings'],
    ['the music', tap('Identify music'), '.music-panel'],
    ['the settings of the chat', tap('Chat settings'), '.chat-panel'],
    ['the search of the chat', tap('Search messages'), '.chat-search'],
    ['the rules of the chat', tap('Chat modes'), '.mode-details'],
    ['the emotes', tap('Choose emote'), '.emote-picker'],
    ['a reply thread', page => page.getByRole('button', { name: /Replying to @River/ }).tap(), '.reply-thread'],
  ] as [string, (page: Page) => Promise<void>, string][]) {
    test('Back closes ' + name + ', by the button and by a swipe', async ({ page }) => {
      const back = await androidBack(page)
      const { push, log } = await open(page)
      push(modes)
      push(reply)
      await expect(log).toContainText('Topic one')
      const thing = page.locator(shown)
      for (const swipe of [false, true]) {
        await show(page)
        await expect(thing).toBeVisible()
        expect(await back(swipe)).toBe(false)
        await expect(thing).not.toBeVisible()
        // On its button again. In a field it would bring up the phone's keyboard.
        await expect(page.locator('button:focus')).toHaveCount(1)
      }
      expect(await back()).toBe(true)
    })
  }

  test('Back goes from the advanced settings of the player to the first ones, and then closes them', async ({ page }) => {
    const back = await androidBack(page)
    await open(page)
    await button(page, 'Player settings').tap()
    const settings = page.locator('.player-settings')
    await settings.getByRole('button', { name: 'Advanced' }).tap()
    await expect(settings.getByLabel('Sleep timer')).toBeVisible()
    expect(await back()).toBe(false)
    await expect(settings.getByRole('button', { name: 'Advanced' })).toBeVisible()
    await back()
    await expect(settings).toHaveCount(0)
  })

  test('a tap beside a menu closes it, and Back is the browser’s again', async ({ page }) => {
    const back = await androidBack(page)
    await open(page)
    const menu = page.locator('.flyout')
    await button(page, 'User menu').tap()
    await expect(menu).toBeVisible()
    await page.locator('.toolbar h1').tap()
    await expect(menu).toHaveCount(0)
    expect(await back()).toBe(true)
  })

  test('a tap on the picture beside the settings or the music only closes them', async ({ page }) => {
    await open(page)
    const video = page.locator('.main-video')
    const { x, y } = (await video.boundingBox())!
    for (const [name, panel] of [['Player settings', '.player-settings'], ['Identify music', '.music-panel']] as const) {
      await button(page, name).tap()
      await expect(page.locator(panel)).toBeVisible()
      await page.touchscreen.tap(x + 60, y + 60)
      await expect(page.locator(panel)).toHaveCount(0)
      await expect(video).toHaveJSProperty('paused', false)
    }
  })

  for (const [what, path, seen] of [
    ['page', [300, 260, 180, 100], page => page.evaluate(() => scrollY > 0)],
    ['chat', [500, 540, 600, 680], page => page.getByRole('log').evaluate(list => list.scrollTop < list.scrollHeight - list.clientHeight - 9)],
  ] as [string, number[], (page: Page) => Promise<boolean>][]) {
    test('a finger that scrolls the ' + what + ' closes a menu, which would take the next Back out of sight', async ({ page }) => {
      const back = await androidBack(page)
      const { menu, finger } = await menuOverChat(page)
      for (const [index, y] of path.entries()) await finger(index ? 'touchMove' : 'touchStart', { x: 60, y })
      await expect.poll(() => seen(page)).toBe(true)
      await expect(menu).toHaveCount(0)
      await finger('touchEnd')
      expect(await back()).toBe(true)
    })
  }

  test('a finger closes a menu as it lands where Back asks no page', async ({ page }) => {
    await page.addInitScript(() => { Reflect.deleteProperty(window, 'CloseWatcher') })
    const { menu, finger } = await menuOverChat(page)
    await finger('touchStart', { x: 60, y: 600 })
    await expect(menu).toHaveCount(0)
    await finger('touchCancel')
  })

  test('a menu closes when the turned phone hides its button', async ({ page }) => {
    const back = await androidBack(page)
    await page.setViewportSize({ width: 915, height: 412 })
    await open(page)
    await button(page, 'Share').tap()
    await expect(page.locator('.flyout')).toBeVisible()
    await page.setViewportSize({ width: 412, height: 915 })
    await expect(page.locator('.flyout')).toHaveCount(0)
    expect(await back()).toBe(true)
  })

  test('a swipe from the edge over the time bar closes what is open, and only that', async ({ page }) => {
    const back = await androidBack(page)
    await open(page)
    const finger = await hand(page)
    const settings = page.locator('.player-settings')
    // On a slow phone the page can get such a swipe to its end, before Back asks.
    for (const path of [[2], [2, 30, 90, 180]]) {
      await button(page, 'Player settings').tap()
      await expect(settings).toBeVisible()
      const { y, height } = (await page.getByLabel('Playback position').boundingBox())!
      for (const [index, x] of path.entries()) await finger(index ? 'touchMove' : 'touchStart', { x, y: y + height / 2 })
      await finger(path.length > 1 ? 'touchEnd' : 'touchCancel')
      await page.mouse.move(100, 700)
      await expect(settings).toBeVisible()
      expect(await back()).toBe(false)
      await expect(settings).toHaveCount(0)
    }
  })

  for (const [name, show] of [
    ['the search of the chat', tap('Search messages')],
    ['a reply thread', page => page.getByRole('button', { name: /Replying to @River/ }).tap()],
  ] as [string, (page: Page) => Promise<void>][]) {
    test('Back leaves ' + name + ' alone while another tab hides it', async ({ page }) => {
      const back = await androidBack(page)
      const { push, log } = await open(page)
      push(reply)
      await expect(log).toContainText('Topic one')
      await show(page)
      await page.getByRole('tab', { name: 'Moments' }).tap()
      expect(await back()).toBe(true)
      await page.getByRole('tab', { name: 'Chat' }).tap()
      expect(await back()).toBe(false)
      expect(await back()).toBe(true)
    })
  }

  test('Back puts the actions of a message away', async ({ page }) => {
    const back = await androidBack(page)
    await open(page)
    await button(page, 'Message actions for @river').tap()
    const actions = page.getByRole('group', { name: 'Message actions for @river' })
    await expect(actions).toHaveCSS('opacity', '1')
    expect(await back()).toBe(false)
    await expect(actions).toHaveCSS('opacity', '0')
    expect(await back()).toBe(true)
  })

  test('Back closes the list of commands, and what a command opened, without the keyboard', async ({ page }) => {
    const back = await androidBack(page)
    const { draft } = await open(page)
    await draft.fill('/')
    const list = page.getByRole('listbox', { name: 'Chat commands' })
    await expect(list).toBeVisible()
    expect(await back()).toBe(false)
    await expect(list).toHaveCount(0)
    await draft.fill('/help')
    await draft.press('Enter')
    const panel = page.locator('.chat-panel')
    await expect(panel).toBeVisible()
    expect(await back()).toBe(false)
    await expect(panel).toHaveCount(0)
    await expect(draft).not.toBeFocused()
  })
})

test.describe('on a tablet with a keyboard', () => {
  test.use({ hasTouch: true, viewport: { width: 1180, height: 820 } })
  test('one Escape closes one thing', async ({ page }) => {
    await open(page)
    await button(page, 'Search messages').tap()
    const search = page.locator('.chat-search')
    await button(page, 'User menu').tap()
    await expect(page.locator('.flyout')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.flyout')).toHaveCount(0)
    await expect(search).toBeVisible()
    await page.keyboard.press('t')
    await expect(page.locator('.watch.theater')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.watch.theater')).toHaveCount(0)
    await expect(search).toBeVisible()
  })
})

test('a mouse that marks the words of a field and ends beside the panel leaves it open', async ({ page }) => {
  await open(page)
  await button(page, 'Chat settings').click()
  const field = page.getByLabel('Highlight words')
  await field.fill('garden')
  const { x, y, height } = (await field.boundingBox())!
  await page.mouse.move(x + 60, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x - 200, y, { steps: 4 })
  await page.mouse.up()
  await expect(field).toBeVisible()
  // Beside it a mouse counts as it goes down.
  await page.mouse.down()
  await expect(field).toHaveCount(0)
})

test('on a computer, an Escape that something else has taken closes no menu', async ({ page }) => {
  const escape = await androidBack(page)
  await open(page)
  await button(page, 'User menu').click()
  expect(await escape()).toBe(true)
  await expect(page.locator('.flyout')).toBeVisible()
})
