import { expect, test, type Page } from '@playwright/test'
import { movableClock, serve } from './fixture'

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
  expect(await read(page, 'signInCards')).toBeUndefined()
  // Every time limit starts with a frame, so none runs while the viewer reads the question.
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'answerNetwork')())
  await expect(form(page)).toBeVisible()
  expect(await read(page, 'signInCards')).toMatchObject([{ backend: 'native', asks: [
    { category: 'storage' }, { category: 'interaction' }, { category: 'evaluation' },
  ] }])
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

test('an answer that comes after Cancel changes nothing', async ({ page }) => {
  await desktop(page, { networkCase: 'closed', holdNetwork: true })
  await page.goto('/#/privacy')
  await button(page, 'Sign in').click()
  await expect.poll(() => asked(page)).toHaveLength(1)
  await button(page, 'Cancel').click()
  await page.evaluate(() => Reflect.get(window, 'answerNetwork')())
  await page.waitForTimeout(300)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(button(page, 'Sign in')).toBeVisible()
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
  // The no was the other window's. This one still finds its account after a reload, which is no reason to ask over there.
  await page.reload()
  await expect(following(page)).toBeVisible()
  await other.waitForTimeout(300)
  expect(await asked(other)).toEqual([])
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
  await page.waitForTimeout(300)
  expect(await asked(page)).toHaveLength(1)
})

test('a question that stays open for long, such as behind another window’s, does not keep the page waiting', async ({ page }) => {
  await movableClock(page)
  await desktop(page, { fixtureReturning: true, holdNetwork: true }, '1')
  await page.goto('/#/privacy')
  await expect.poll(() => asked(page)).toHaveLength(1)
  const cancel = button(page, 'Cancel')
  await expect(cancel).toHaveText('')
  await page.clock.fastForward(5000)
  await expect(cancel).toHaveText('Cancel')
  await page.clock.fastForward(600_000)
  await page.evaluate(() => Reflect.get(window, 'answerNetwork')())
  await expect(following(page)).toBeVisible()
})

for (const where of ['/', '/#/following']) test('reading Twitch waits for the viewer, and a closed question does not come back by itself at ' + where, async ({ page }) => {
  await movableClock(page)
  await desktop(page, { fixtureReturning: true, holdStorage: true }, '1')
  await page.goto(where)
  await expect.poll(() => asked(page, 'storage')).toHaveLength(1)
  await page.clock.fastForward(600_000)
  await page.evaluate(() => {
    Object.assign(window, { holdStorage: false, storageCase: 'closed' })
    Reflect.get(window, 'answerStorage')()
  })
  const refusal = page.locator('main').getByText('Twitch access declined. If FKN Desktop no longer asks, restart it.')
  await expect(refusal).toBeVisible()
  await page.waitForTimeout(300)
  expect(await asked(page, 'storage')).toHaveLength(1)
  await page.evaluate(() => Object.assign(window, { holdStorage: true, storageCase: undefined }))
  await page.locator('main').getByRole('button', { name: 'Retry' }).first().click()
  await expect.poll(() => asked(page, 'storage')).toHaveLength(2)
  await page.clock.fastForward(600_000)
  await page.evaluate(() => Reflect.get(window, 'answerStorage')())
  await expect(page.locator('main .tile').first()).toBeVisible()
  await expect(refusal).toHaveCount(0)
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

test('extension 0.1.82+ handles sign-out and ended-session reload loops without hanging and shows extension refusal text', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Object.assign(window, { signedOutExtension: true, copyStays: true, fixtureReturning: true })
  })
  await page.goto('/#/privacy')
  await button(page, 'Sign in').click()
  await expect.poll(() => asked(page)).toEqual(['network www.twitch.tv'])
  await expect(following(page)).toBeVisible()
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await expect(button(page, 'Sign in')).toBeVisible({ timeout: 5000 })
  expect([await read(page, 'twitchLogouts'), await flag(page)]).toEqual([1, null])

  // Signing in again while the browser still holds the ended session resolves as a guest and opens Twitch's form.
  await button(page, 'Sign in').click()
  await expect(form(page)).toBeVisible({ timeout: 5000 })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Sign in to Twitch' })).toHaveCount(0)

  await page.addInitScript(() => Reflect.set(window, 'networkCase', 'closed'))
  await page.reload()
  await button(page, 'Sign in').click()
  await expect(page.getByRole('alert')).toContainText('Twitch access declined. If FKN Extension no longer asks, clear the refusal in its toolbar popup.')
})
