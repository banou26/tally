import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const following = (page: Page) => page.getByRole('link', { name: 'Following', exact: true })
const form = (page: Page) => page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue')
const read = (page: Page, key: string) => page.evaluate(name => Reflect.get(window, name), key)
const jars = async (page: Page) => [...new Set((await read(page, 'twitchVisits') as string[][]).map(([, cookies]) => cookies))]
/** What FKN Desktop asked the viewer since the page opened. */
const asked = async (page: Page, category = 'network') =>
  ((await read(page, 'questions') ?? []) as string[]).filter(question => question.startsWith(category))
const flag = (page: Page) => page.evaluate(() => localStorage.getItem('tally.reconnect'))

/** FKN Desktop from 0.1.0-alpha.3 on, whose own frames can do what Tally needs on Twitch. `stored` is an earlier sign-in. */
const desktop = async (page: Page, state: Record<string, unknown> = {}, stored?: string) => {
  await serve(page, 'dist')
  await page.addInitScript(([extra, stored]) => {
    Object.assign(window, { desktopBridge: 'current' }, extra)
    if (stored && !sessionStorage.getItem('stored')) localStorage.setItem('tally.reconnect', stored)
    if (stored) sessionStorage.setItem('stored', '1')
  }, [state, stored] as const)
}

test('FKN Desktop opens Twitch itself once the viewer allows it, through Following, a reload and Log Out', async ({ page }) => {
  await desktop(page)
  await page.addInitScript(() => Object.assign(window, {
    holdNetwork: !localStorage.getItem('tally.reconnect'), fixtureReturning: localStorage.getItem('tally.reconnect') === '1',
  }))
  await page.goto('/#/privacy')
  await button(page, 'Sign in').click()
  await expect.poll(() => asked(page)).toEqual(['network www.twitch.tv'])
  // Every time limit starts with a frame, so none runs while the viewer reads the question.
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'answerNetwork')())
  await expect(form(page)).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Sign in to Twitch' })).not.toContainText('FKN cloud')
  await form(page).click()
  await following(page).click()
  const live = page.locator('main .tile[href="#/live/studio"]')
  await expect(live).toBeVisible()
  expect(await asked(page)).toHaveLength(1)
  expect(await jars(page)).toEqual(['native'])
  expect(await flag(page)).toBe('1')
  await page.reload()
  await expect(live).toBeVisible()
  expect(await jars(page)).toEqual(['native'])
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await expect(button(page, 'Sign in')).toBeVisible()
  expect([await read(page, 'twitchLogouts'), await read(page, 'cookieClears'), await flag(page)]).toEqual([1, undefined, null])
})

test('after a refusal nothing opens, and Try again helps only where FKN Desktop asks again', async ({ page }) => {
  await desktop(page, { networkCase: 'closed' })
  await page.goto('/#/privacy')
  await button(page, 'Sign in').click()
  const notice = page.getByRole('alert')
  const again = notice.getByRole('button', { name: 'Try again' })
  await expect(notice).toContainText('Twitch access declined. If FKN Desktop no longer asks, restart it.')
  await expect(page.locator('dialog[open], iframe')).toHaveCount(0)
  await page.evaluate(() => Reflect.deleteProperty(window, 'networkCase'))
  await again.click()
  await expect(form(page)).toBeVisible()
  await expect(notice).toHaveCount(0)
  expect(await asked(page)).toHaveLength(2)

  // A no, unlike a closed question, is kept until FKN Desktop closes.
  await page.addInitScript(() => Reflect.set(window, 'networkCase', 'denied'))
  await page.reload()
  await button(page, 'Sign in').click()
  await expect(notice).toBeVisible()
  await again.click()
  await expect(notice).toContainText('Twitch access declined.')
  await expect(page.locator('dialog[open], iframe')).toHaveCount(0)
  expect(await asked(page)).toHaveLength(1)
})

test('a refusal at the start stays silent, is not asked at the next one and leaves other windows signed in', async ({ page, context }) => {
  await desktop(page, { fixtureReturning: true }, '1')
  await page.goto('/#/privacy')
  await expect(following(page)).toBeVisible()
  const other = await context.newPage()
  await desktop(other, { fixtureReturning: true, networkCase: 'closed' })
  await other.goto('/#/privacy')
  await expect(button(other, 'Sign in')).toBeVisible()
  await expect(other.getByRole('alert')).toHaveCount(0)
  expect([await asked(other), await read(other, 'twitchVisits')]).toEqual([['network www.twitch.tv'], undefined])
  await other.reload()
  await expect(button(other, 'Sign in')).toBeVisible()
  expect(await asked(other)).toEqual([])
  await expect(following(page)).toBeVisible()
})

test('of two windows that start together, the one that says yes is signed in', async ({ page, context }) => {
  const other = await context.newPage()
  for (const tab of [page, other]) {
    await desktop(tab, { fixtureReturning: true, holdNetwork: true }, '1')
    await tab.goto('/#/privacy')
    await expect.poll(() => asked(tab)).toHaveLength(1)
  }
  const answer = (tab: Page, networkCase?: string) => tab.evaluate(networkCase => {
    Reflect.set(window, 'networkCase', networkCase)
    Reflect.get(window, 'answerNetwork')()
  }, networkCase)
  await answer(page, 'closed')
  await expect(button(page, 'Sign in')).toBeVisible()
  await answer(other)
  await expect(following(other)).toBeVisible()
  expect(await flag(other)).toBe('1')
})

test('inside FKN, whoever is still signed out is sent back to the form, since a link could not open there', async ({ page }) => {
  await desktop(page)
  await page.route('https://tally.test/shell', route => route.fulfill({ contentType: 'text/html',
    body: '<iframe src="/#/privacy" style="width: 1200px; height: 680px"></iframe>' }))
  await page.goto('/shell')
  const app = page.frameLocator('iframe').first()
  await app.getByRole('button', { name: 'Sign in', exact: true }).click()
  await app.getByRole('button', { name: 'Check sign-in' }).click()
  await expect(app.getByRole('dialog').getByRole('status')).toHaveText('You\u2019re still signed out. Finish signing in, then check again.')
})

test('a cloud sign-in from an older FKN Desktop stays there until Log Out, also after a refusal', async ({ page }) => {
  await desktop(page, { fixtureReturning: true, networkCase: 'closed', holdSessionCheck: true }, 'cloud')
  await page.goto('/#/following')
  await button(page, 'Cancel').click()
  await button(page, 'Sign in').click()
  await expect(page.getByRole('alert')).toContainText('Twitch access declined.')
  expect(await flag(page)).toBe('cloud')
  await page.addInitScript(() => Object.assign(window, { holdSessionCheck: false, networkCase: undefined }))
  await page.reload()
  await expect(page.locator('main .tile[href="#/live/studio"]')).toBeVisible()
  expect(await jars(page)).toEqual(['persistent'])
  expect(await asked(page)).toEqual([])
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await button(page, 'Sign in').click()
  await expect(form(page)).toBeVisible()
  expect((await read(page, 'twitchVisits') as string[][]).at(-1)).toEqual(['https://www.twitch.tv/login', 'native'])
})
