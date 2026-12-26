import { expect, test, type Page } from '@playwright/test'
import { button, open } from './chat-fixture'
import { invite } from '../fixtures/party'
import { serve } from './fixture'

/** FKN's frame, which lies over the page from the start and shows itself for a question. A press on Allow takes it away. */
const broker = (page: Page) => page.evaluate(() => new Promise<void>(ready => {
  const frame = document.createElement('iframe')
  frame.title = 'FKN'
  frame.name = 'question'
  frame.style.cssText = 'position: fixed; inset: 0; width: 100%; height: 100%; border: 0; z-index: 2147483647; clip-path: inset(100%)'
  frame.srcdoc = '<button style="position: fixed; inset: 45% 35%">Allow</button>'
  frame.onload = () => {
    frame.contentDocument!.querySelector('button')!.onclick = () => frame.remove()
    ready()
  }
  document.body.append(frame)
}))
const allow = async (page: Page) => {
  const frame = page.locator('iframe[name=question]')
  await frame.evaluate((node: HTMLElement) => { node.style.clipPath = 'none' })
  await frame.contentFrame().getByRole('button', { name: 'Allow' }).click()
  await expect(frame).toHaveCount(0)
}

/** Tab goes back from the first button, and then once around. Whatever it comes to outside the panel is returned, except the player that holds it in full screen. */
const strays = async (page: Page) => {
  const stops = await page.locator('dialog').last().evaluate(panel => {
    const found: string[] = []
    Object.assign(window, { strays: found })
    document.addEventListener('focusin', event => {
      const node = event.target as Element
      if (!panel.contains(node) && !node.matches('.player:fullscreen')) found.push(node.outerHTML.slice(0, 150))
    })
    panel.querySelector('button')!.focus()
    return panel.querySelectorAll('a, button, input, select, iframe').length
  })
  for (let n = 0; n < 2; n++) await page.keyboard.press('Shift+Tab')
  for (let n = 0; n < stops + 8; n++) await page.keyboard.press('Tab')
  return page.evaluate(() => Reflect.get(window, 'strays'))
}
const full = (page: Page, on: boolean) => page.locator('section.player').evaluate(async (node, on) => {
  const changed = new Promise(done => document.addEventListener('fullscreenchange', done, { once: true }))
  await (on ? node.requestFullscreen() : document.exitFullscreen())
  await changed
}, on)

for (const [name, opener, item] of [
  ['Settings', 'Settings'], ['Notifications', 'My notifications'], ['Clip a moment', 'Clip a moment'], ['Watch together', 'Watch together'],
  ['Drops & Rewards', 'User menu', 'Drops & Rewards'], ['Get Bits', 'User menu', 'Get Bits'], ['Stories', 'User menu', 'Open stories'],
] as const) {
  test('FKN can ask something over ' + name, async ({ page }) => {
    await open(page)
    await broker(page)
    // A press in Safari gives a button no focus, and neither does this event.
    await button(page, opener).dispatchEvent('click')
    if (item) await page.locator('.profile-menu').getByRole('button', { name: item }).dispatchEvent('click')
    const panel = page.getByRole('dialog', { name, exact: true })
    await expect(panel).toHaveAttribute('aria-modal', 'true')
    // The page is dim below it, header included. Only the short list under the bell leaves it as it is.
    await expect(page.locator('.scrim')).toHaveCSS('background-color', name === 'Notifications' ? 'rgba(0, 0, 0, 0)' : 'rgba(3, 3, 8, 0.533)')
    expect(await button(page, opener).evaluate(node => {
      const app = document.querySelector<HTMLElement>('#app')!, { x, y } = node.getBoundingClientRect()
      app.inert = false
      const top = document.elementFromPoint(x + 5, y + 5)!
      app.inert = true
      return node.contains(top)
    })).toBe(false)
    await expect.poll(() => panel.evaluate(node => node.contains(document.activeElement))).toBe(true)
    await allow(page)
    await expect(panel).toBeVisible()
    expect(await strays(page)).toEqual([])
    // Tab can have ended in a page of Twitch, which keeps its keys.
    await panel.getByRole('button', { name: /^Close/ }).focus()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(button(page, opener)).toBeFocused()
  })
}

test('a press closes a panel only if it begins and ends beside it, and so does Android\u2019s Back', async ({ page }) => {
  const { draft } = await open(page)
  // The chat sends through a hidden page of Twitch, which stays for a while.
  const hidden = page.getByTitle('Twitch account')
  await draft.fill('Hello')
  await draft.press('Enter')
  await expect(hidden).toHaveJSProperty('inert', true)
  const panel = page.getByRole('dialog', { name: 'Watch together' })
  const code = panel.getByLabel('Invite link or code')
  await button(page, 'Watch together').click()
  await code.fill('Half of a code')
  const field = (await code.boundingBox())!
  const y = field.y + field.height / 2, beside = 30
  for (const [from, to] of [[field.x + 30, beside], [beside, field.x + 30]] as const) {
    await page.mouse.move(from, y)
    await page.mouse.down()
    await page.mouse.move(to, y, { steps: 3 })
    await page.mouse.up()
    await expect(code).toHaveValue('Half of a code')
  }
  // An input method ends its own work with Escape.
  await code.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })
  await expect(code).toHaveValue('Half of a code')
  await page.mouse.click(beside, y)
  await expect(panel).toHaveCount(0)
  await expect(hidden).toHaveJSProperty('inert', true)
  await button(page, 'Watch together').click()
  await expect(panel).toBeVisible()
  test.skip(!await page.evaluate(() => 'closedBy' in HTMLDialogElement.prototype), 'No close request here')
  // Where Tally leaves the key alone, the browser takes it for the same request as Back on a phone.
  await page.evaluate(() => window.addEventListener('keydown', event => event.stopImmediatePropagation(), { capture: true }))
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('the page behind a panel does not scroll', async ({ page }) => {
  await open(page)
  const scrolled = () => page.evaluate(() => scrollY)
  await page.locator('.toolbar h1').hover()
  await page.mouse.wheel(0, 90)
  await expect.poll(scrolled).toBe(90)
  await button(page, 'Settings').click()
  const heading = page.getByRole('dialog', { name: 'Settings' }).getByRole('heading', { name: 'Settings' })
  const panel = page.locator('.panel')
  for (const place of [heading, page.locator('.scrim')]) {
    await place.hover({ position: { x: 5, y: 5 } })
    // Down to its end, on from there, and back.
    await page.mouse.wheel(0, 90)
    await expect(panel).toHaveJSProperty('scrollTop', 1)
    await page.mouse.wheel(0, 90)
    await page.mouse.wheel(0, -90)
    await expect(panel).toHaveJSProperty('scrollTop', 0)
    expect(await scrolled()).toBe(90)
  }
})

test('a panel stays open and keeps its text when full screen ends or begins', async ({ page }) => {
  await open(page)
  test.skip(!await page.evaluate(() => document.fullscreenEnabled), 'Fullscreen API unavailable')
  await full(page, true)
  await page.locator('section.player').press('b')
  const panel = page.getByRole('dialog', { name: 'Save a moment' })
  const name = panel.getByLabel('Moment name')
  let text = 'The cabin'
  await name.fill(text)
  // The player hides the pointer with its controls.
  await page.locator('.player .controls').evaluate(node => node.setAttribute('data-quiet', ''))
  await expect(page.locator('section.player')).toHaveCSS('cursor', 'none')
  await expect(page.locator('.scrim')).toHaveCSS('cursor', 'auto')
  for (const on of [false, true, false]) {
    await full(page, on)
    // When full screen begins, Chromium takes the focus from everything outside it.
    if (on) await name.click()
    await page.keyboard.type('!')
    await expect(name).toHaveValue(text += '!')
    // Only what a viewer sees can be pressed.
    await name.click()
    expect(await strays(page)).toEqual([])
    await name.evaluate((node: HTMLInputElement) => { node.focus(); node.setSelectionRange(99, 99) })
  }
  await panel.getByRole('button', { name: 'Save moment' }).click()
  await expect(panel).toHaveCount(0)
  await expect(page.locator('.seek-track i[title="' + text + '"]')).toBeVisible()
  // Once closed, it does not come back with the next full screen.
  await full(page, true)
  await full(page, false)
  await button(page, 'Settings').click()
})

test('a purchase ends full screen, and its page of Twitch loads once', async ({ page }) => {
  await open(page)
  test.skip(!await page.evaluate(() => document.fullscreenEnabled), 'Fullscreen API unavailable')
  await full(page, true)
  await button(page, 'Show fullscreen chat').click()
  await page.getByTitle('Bits balance').click()
  await page.frameLocator('iframe[title="Purchase Bits"]').getByRole('button', { name: '500 Bits' }).click()
  expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(false)
  expect(await page.evaluate(() => Reflect.get(window, 'purchaseVisits').length)).toBe(1)
})

test('of two panels only the upper one closes, and the page stays shut off until both are gone', async ({ page }) => {
  await serve(page)
  await page.route(/\/assets\/rooms-[\w-]{8}\.js$/, route => route.fulfill({ contentType: 'text/javascript',
    body: 'export const create = () => {}; export const join = () => new Promise((_, refuse) => { window.refuse = refuse })' }))
  const settings = page.locator('dialog[aria-label=Settings]'), party = page.locator('dialog[aria-label="Watch together"]')
  // The party's panel opens by itself, once joining has failed.
  const both = async () => {
    await page.goto('/party#' + invite)
    await button(page, 'Settings').click()
    await expect.poll(() => page.evaluate(() => Reflect.has(window, 'refuse'))).toBe(true)
    await page.evaluate(() => Reflect.get(window, 'refuse')(Error()))
    await expect(party).toBeVisible()
    expect(await strays(page)).toEqual([])
  }
  await both()
  await page.keyboard.press('Escape')
  await expect(party).toHaveCount(0)
  await expect(settings).toBeVisible()
  expect(await strays(page)).toEqual([])
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await both()
  await page.evaluate(() => { location.hash = '#/library' })
  await expect(settings).toHaveCount(0)
  expect(await strays(page)).toEqual([])
  await page.keyboard.press('Escape')
  await expect(party).toHaveCount(0)
  await page.getByRole('banner').getByRole('link', { name: 'Browse' }).click()
})
