import { expect, test, type Page } from '@playwright/test'
import { button, open } from './chat-fixture'
import { saved, serve } from './fixture'
import { broken, live, loading, nothing, pages, portrait, side } from '../fixtures/following'

/** Followed channels with their viewers, 0 for one that is offline. */
type Followed = Record<string, number>
const lakes = (count: number): Followed => Object.fromEntries(Array.from({ length: count }, (_, i) => ['lake' + i, 500 - i]))
const livePage = '/directory/following/live'
/** What Twitch's pages and its answers say from now on. Its sidebar starts with twelve channels. */
const twitch = (rows: Followed) => {
  const all = Object.entries(rows)
  const on = all.filter(([, viewers]) => viewers)
  const rail = all.slice(0, 12).map(([login, viewers]) => side.replaceAll('studio', login).replace('Studio', login)
    .replace('1.8K', viewers ? String(viewers) : 'Offline')).join('')
  return {
    fixtureRail: rail, accountRail: rail, fixtureLive: Object.fromEntries(on), fixtureFollows: Object.fromEntries(all.map(([login]) => [login, 'off'])),
    fixturePages: { ...pages, '/directory/following/channels': all.map(([login]) => portrait(login)).join(''), [livePage]: on.map(([login, viewers]) =>
      live(login, login + ' paints', login).replace('1.8K', String(viewers))).join('') || nothing.live },
  }
}
const later = (page: Page, state: object) => page.evaluate(state => { Object.assign(window, state) }, state)
const visit = (page: Page, hash: string) => page.evaluate(hash => { location.hash = hash }, hash)
const home = async (page: Page, state: object, address = '/') => {
  await page.clock.install()
  await serve(page, 'dist')
  await page.addInitScript(state => {
    Object.assign(window, { fixtureReturning: true, channelPage: true }, state)
    if (window === top) sessionStorage.setItem('tally.reconnect', '1')
  }, state)
  await page.goto(address)
}
const followed = (page: Page) => page.getByRole('region', { name: 'Followed Channels' })
const row = (page: Page, login: string) => page.locator('.rail-row[href="#/live/' + login + '"]')
/** The sidebar from top to bottom, with a star for a channel that is live. */
const names = (page: Page) => followed(page).locator('.rail-row').evaluateAll(rows =>
  rows.map(row => row.getAttribute('href')!.replace('#/live/', '') + (row.hasAttribute('data-live') ? '*' : '')))
const bell = (page: Page) => button(page, 'My notifications')
/** Twitch pages that Tally has opened so far. */
const opened = (page: Page): Promise<string[]> => page.evaluate(() => Reflect.get(window, 'framePaths') ?? [])
const looks = async (page: Page) => (await opened(page)).filter(path => path === livePage).length
const asks = (page: Page): Promise<number> => page.evaluate(() => Reflect.get(window, 'directoryAsks') ?? 0)
const asked = (page: Page, operation: string): Promise<number> => page.evaluate(operation => (Reflect.get(window, 'chatOperations') ?? [])
  .filter(({ name }: { name: string }) => name === operation).length, operation)
/** Something makes Tally ask the account once more, and Tally has all of its answers. A clock that runs from an answer starts only then. */
const answered = async (page: Page, operation: string, ask: () => Promise<void>) => {
  const before = await asked(page, operation)
  await ask()
  await expect.poll(() => asked(page, operation)).toBe(before + 1)
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'chatAnswers') === Reflect.get(window, 'chatOperations').length)).toBe(true)
}
/** Half a minute passes at a stream, and Tally looks for a bonus. */
const watch = (page: Page) => answered(page, 'TallyBonus', () => page.clock.fastForward(31_000))
const leave = (page: Page, back = true) => page.evaluate(back => {
  for (const hidden of back ? [true, false] : [true]) {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  }
}, back)
/** Come back to the tab after a while, and let Tally look who is live. */
const comeBack = async (page: Page) => {
  const before = await looks(page)
  await page.clock.runFor(151_000)
  await leave(page)
  await expect.poll(() => looks(page)).toBe(before + 1)
  await page.clock.runFor(14_000)
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
}

test('while a stream plays the sidebar and the bell keep up, in the Twitch page that chat has open', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(state => { Object.assign(window, state) }, twitch({ studio: 1800, pond: 0 }))
  await open(page)
  await expect(row(page, 'studio')).toHaveAttribute('data-live')
  await expect(row(page, 'pond')).not.toHaveAttribute('data-live')
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  const before = await opened(page)
  await later(page, twitch({ pond: 950, reed: 12 }))
  await page.clock.fastForward(31_000)
  await expect(row(page, 'pond')).toHaveAccessibleName(/950/)
  await expect(row(page, 'reed')).toHaveAccessibleName(/12/)
  await expect(row(page, 'studio')).not.toHaveAttribute('data-live')
  await expect(bell(page)).toHaveAttribute('data-unread', 'true')
  await bell(page).click()
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toContainText('Reed')
  await page.keyboard.press('Escape')
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  await later(page, twitch({ pond: 700 }))
  for (let i = 0; i < 4; i++) await watch(page)
  expect(await asked(page, 'TallyFollowedLive')).toBe(1)
  await page.clock.fastForward(31_000)
  await expect(row(page, 'pond')).toHaveAccessibleName(/700/)
  await expect(row(page, 'reed')).not.toHaveAttribute('data-live')
  // Somebody who stops is no news.
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  // Chat's own page, for the bonus.
  expect(await opened(page)).toEqual([...before, '/directory/following/channels'])
})

test('back at a playing stream chat’s page answers, and every channel shares that answer and the order of the rows', async ({ page }) => {
  await page.clock.install()
  // Twitch's sidebar has an order of its own. Its answers go by viewers.
  const state = twitch({ studio: 10, lake: 900, reed: 300, pond: 0 })
  await page.addInitScript(state => { Object.assign(window, state) }, state)
  await open(page)
  await expect.poll(() => names(page)).toEqual(['studio*', 'lake*', 'reed*', 'pond'])
  await leave(page, false)
  await page.clock.fastForward(600_000)
  await later(page, { ...state, fixtureLive: { lake: 950, pond: 400, studio: 11 } })
  // Twitch takes its time to answer chat. No other page opens meanwhile.
  await page.evaluate(() => { Reflect.get(window, 'accountOptions').chat.handle = () => new Promise(done => { setTimeout(done, 200) }) })
  await leave(page)
  await expect(row(page, 'pond')).toHaveAttribute('data-live')
  expect(await names(page)).toEqual(['studio*', 'lake*', 'pond*', 'reed'])
  for (const login of ['pond', 'lake', 'pond']) {
    await answered(page, 'TallyChat', () => visit(page, '#/live/' + login))
    await watch(page)
  }
  expect(await asked(page, 'TallyFollowedLive')).toBe(1)
  expect(await looks(page)).toBe(0)
})

test('the stream on the screen does not light the bell, also after leaving it', async ({ page }) => {
  await home(page, { ...twitch({ studio: 1800, lake: 0, pond: 0 }), catalogPage: true, accountOptions: { chat: {} } })
  await expect(row(page, 'studio')).toHaveAttribute('data-live')
  await later(page, twitch({ studio: 1800, lake: 900, pond: 0 }))
  await visit(page, '#/live/lake')
  await expect(row(page, 'lake')).toHaveAttribute('data-live')
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  await visit(page, '#/directory')
  await expect(page.getByRole('heading', { name: 'Browse' })).toBeVisible()
  await expect(bell(page)).not.toHaveAttribute('data-unread')
})

test('coming back to the tab and opening the bell look who is live, and time alone never opens a page of Twitch', async ({ page }) => {
  await saved(page, { 'hide/moor': { at: 5, value: true } })
  await home(page, twitch({ studio: 1800, pond: 0, moor: 0 }))
  await expect(row(page, 'studio')).toHaveAttribute('data-live')
  const before = await opened(page)
  await later(page, twitch({ studio: 1800, pond: 0, moor: 70 }))
  await page.clock.runFor(600_000)
  await leave(page, false)
  await page.clock.runFor(600_000)
  expect(await opened(page)).toEqual(before)
  await comeBack(page)
  // A channel that the viewer has hidden is no news.
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  await later(page, twitch({ studio: 0, pond: 950, moor: 70 }))
  await comeBack(page)
  await expect(row(page, 'pond')).toHaveAttribute('data-live')
  await expect(row(page, 'studio')).not.toHaveAttribute('data-live')
  await expect(bell(page)).toHaveAttribute('data-unread', 'true')
  await leave(page)
  await page.clock.runFor(1000)
  expect(await opened(page)).toEqual([...before, livePage, livePage])
  await later(page, twitch({ studio: 1700, pond: 0 }))
  await page.clock.runFor(151_000)
  await bell(page).click()
  await page.clock.runFor(1000)
  await expect(row(page, 'pond')).not.toHaveAttribute('data-live')
  // The open panel already shows who has started.
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toContainText('studio')
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  await page.keyboard.press('Escape')
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  expect(await opened(page)).toEqual([...before, livePage, livePage, livePage])
})

test('among more live channels than Twitch’s sidebar lists, one that ends and one that starts are noticed', async ({ page }) => {
  const state = (rows: Followed) => {
    const made = twitch({ ...rows, dune: 3 })
    const cards = made.fixturePages[livePage]!.split(/(?=<article>)/)
    // A category that Tally leaves out. Twitch mounts the last cards when its page grows.
    const last = [...cards.slice(24, -1), cards.at(-1)!.replace('category/art">Art', 'category/slots">Slots')]
    return { ...made, fixturePages: { ...made.fixturePages, [livePage]: cards.slice(0, 24).join('') }, followingBatches: { [livePage]: [last.join('')] } }
  }
  const { lake13: _, ...rows } = lakes(30)
  await home(page, state(lakes(30)))
  await followed(page).getByRole('button', { name: 'Show More' }).click()
  await expect(row(page, 'lake29')).toHaveAttribute('data-live')
  await expect(followed(page).locator('.rail-row[data-live]')).toHaveCount(30)
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  expect(await looks(page)).toBe(1)
  await later(page, state({ fresh: 900, ...rows }))
  await comeBack(page)
  await expect(row(page, 'fresh')).toHaveAttribute('data-live')
  await expect(row(page, 'lake13')).not.toHaveAttribute('data-live')
  await expect(followed(page).locator('.rail-row[data-live]')).toHaveCount(30)
  await expect(bell(page)).toHaveAttribute('data-unread', 'true')
})

for (const [name, state, left] of [
  ['a card that gives no answer ends no stream', { brokenCard: '/lake13' }, 14],
  ['a Live page that does not finish loading ends no stream', { fixturePages: { [livePage]: loading } }, 14],
  ['a Live page that Twitch could not load ends no stream', { fixturePages: { [livePage]: broken } }, 14],
  ['a Live page that says nobody is live ends every stream', twitch({}), 0],
] as const) test(name, async ({ page }) => {
  await home(page, twitch(lakes(14)))
  const on = followed(page).locator('.rail-row[data-live]')
  await followed(page).getByRole('button', { name: 'Show More' }).click()
  await expect(on).toHaveCount(14)
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
  await later(page, state)
  await comeBack(page)
  await expect(on).toHaveCount(left)
  await expect(followed(page).locator('.rail-row')).toHaveCount(14)
})

test('a sidebar row that gives no answer sends Tally to the Live page', async ({ page }) => {
  await home(page, { ...twitch({ studio: 1800, pond: 0 }), brokenCard: '/studio' })
  await expect.poll(() => looks(page)).toBe(1)
})

test('Home starts again from Twitch’s own list, in its order and without a channel unfollowed there', async ({ page }) => {
  await home(page, twitch({ studio: 1800, pond: 950, reed: 0 }))
  await expect.poll(() => names(page)).toEqual(['studio*', 'pond*', 'reed'])
  await later(page, twitch({ harbor: 2000, studio: 1700, dune: 0 }))
  await visit(page, '#/directory')
  await visit(page, '#/')
  await expect.poll(() => names(page)).toEqual(['harbor*', 'studio*', 'dune'])
})

test('a channel unfollowed while Tally looks does not come back', async ({ page }) => {
  await home(page, twitch({ studio: 1800, pond: 950, reed: 0 }), '/#/following/channels')
  await expect(row(page, 'pond')).toHaveAttribute('data-live')
  await later(page, { holdCard: '/pond' })
  await page.clock.runFor(151_000)
  await leave(page)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'releaseCard'))).toBe(true)
  await button(page, 'Unfollow studio').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Unfollow', exact: true }).click()
  await expect(row(page, 'studio')).toHaveCount(0)
  await later(page, { holdCard: undefined })
  await page.evaluate(() => { Reflect.get(window, 'releaseCard')() })
  await page.clock.runFor(1000)
  expect(await names(page)).toEqual(['pond*', 'reed'])
})

test('a no while Tally looks takes the list away, and an ended sign-in shows', async ({ page }) => {
  await home(page, twitch({ studio: 1800, pond: 950, reed: 0 }))
  await expect(row(page, 'pond')).toHaveAttribute('data-live')
  await later(page, { denyDirectory: true })
  await page.clock.runFor(151_000)
  await leave(page)
  await expect(followed(page).locator('.rail-row')).toHaveCount(0)
  const before = await asks(page)
  await page.clock.runFor(600_000)
  await leave(page)
  await bell(page).click()
  await page.clock.runFor(1000)
  expect(await asks(page)).toBe(before)
})

test('a sign-in that has ended is noticed when Tally looks', async ({ page }) => {
  await home(page, twitch({ studio: 1800, pond: 0 }))
  await expect(row(page, 'studio')).toHaveAttribute('data-live')
  await later(page, { expired: true })
  await page.clock.runFor(151_000)
  await leave(page)
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeVisible()
  await expect(followed(page)).toHaveCount(0)
})

test('after a no Tally does not ask again by itself, and after a yes it looks again', async ({ page }) => {
  await home(page, { ...twitch(lakes(14)), denyDirectory: true })
  await expect.poll(() => asks(page)).toBe(1)
  await page.clock.runFor(600_000)
  await leave(page)
  await bell(page).click()
  await page.clock.runFor(1000)
  expect(await asks(page)).toBe(1)
  await page.keyboard.press('Escape')
  await later(page, { denyDirectory: false })
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect.poll(() => looks(page)).toBe(1)
})

test('after a no on a channel page Tally does not ask again by itself', async ({ page }) => {
  await home(page, { ...twitch({ lake: 500, pond: 0 }), denyAccountRead: true, denyDirectory: true }, '/#/live/lake')
  await expect(page.getByText('Permission declined.')).toBeVisible()
  await page.clock.runFor(600_000)
  await leave(page)
  await page.clock.runFor(12_000)
  expect(await asks(page)).toBe(0)
})

test('neither a search nor a tab in the background opens Twitch’s Live page', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }) })
  await home(page, twitch(lakes(14)))
  await expect(row(page, 'lake0')).toHaveAttribute('data-live')
  await page.clock.runFor(2000)
  expect(await looks(page)).toBe(0)
  await comeBack(page)
  await page.clock.runFor(151_000)
  await visit(page, '#/search?term=studio')
  await expect.poll(async () => (await opened(page)).at(-1)).toBe('/search')
  await page.clock.runFor(2000)
  expect(await looks(page)).toBe(1)
})

test('after a new sign-in Tally looks at once', async ({ page }) => {
  await home(page, twitch(lakes(14)))
  await expect.poll(() => looks(page)).toBe(1)
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
  await page.getByRole('button', { name: 'User menu' }).click()
  await page.getByRole('button', { name: 'Log Out', exact: true }).click()
  await expect(followed(page)).toHaveCount(0)
  await later(page, { fixtureReturning: true })
  await page.getByRole('button', { name: 'Sign in' }).first().click()
  await expect.poll(() => looks(page)).toBe(2)
})
