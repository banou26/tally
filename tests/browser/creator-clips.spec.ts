import { expect, test, type Page } from '@playwright/test'
import { serve, stored } from './fixture'

const setup = async (page: Page, mode = 'open', start = '/#/clips/created', dir = 'dist') => {
  await serve(page, dir)
  await page.route(/\/assets\/platform-[\w-]+\.js$/, route => route.fulfill({
    path: 'tests/browser/creator-frames.mjs', contentType: 'text/javascript',
  }))
  await page.route('https://tally.test/assets/twitch-frames.mjs', route => route.fulfill({
    path: 'tests/browser/twitch-frames.mjs', contentType: 'text/javascript',
  }))
  await page.addInitScript(mode => {
    Object.assign(window, { fixtureReturning: true, channelPage: true, clipMode: mode })
    if (window === window.top && mode !== 'guest') sessionStorage.setItem('tally.reconnect', '1')
  }, mode)
  await page.goto(start)
  if (mode !== 'guest') await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const options = (page: Page) => button(page, 'Download options for River at dawn')
const clipActions = (page: Page) => page.evaluate(() => Reflect.get(window, 'clipActions') ?? [])
const pick = (page: Page) => button(page, 'Download Landscape')
/** The button that Tally presses for it, on a Japanese dashboard. */
const landscape = '横画面バージョンをダウンロード'

test('My clips checks the selected row and only uses an offered native download after confirmation', async ({ page }) => {
  await setup(page, 'open', '/#/live/lake', 'build')
  const video = await page.locator('.main-video').elementHandle()
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  expect(await clipActions(page)).toEqual([])
  await button(page, 'User menu').click()
  await page.getByRole('link', { name: 'My clips' }).click()
  await expect(page.getByRole('heading', { name: 'Clips', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'River at dawn' })).toHaveAttribute('href', '#/clip/RiverAtDawn')
  await expect(page.locator('.clip-rows strong')).toHaveText(['Quiet field', 'River at dawn'])
  await expect(page.locator('iframe[title="My clips"]')).toHaveCount(0)
  expect(await clipActions(page)).toEqual(['open created'])
  await options(page).click()
  await expect(pick(page)).toBeVisible()
  await expect(button(page, 'Download Portrait')).toHaveCount(0)
  expect(await clipActions(page)).toEqual(['open created', 'open created', 'Share River at dawn'])
  await expect(page.locator('a[href*="delivery="]')).toHaveCount(0)
  for (const [width, height] of [[1280, 720], [820, 620], [320, 580]] as const) {
    await page.setViewportSize({ width, height })
    await pick(page).scrollIntoViewIfNeeded()
    const player = (await page.locator('.watch.mini').boundingBox())!
    const action = (await pick(page).boundingBox())!
    expect(action.x + action.width <= player.x || action.y + action.height <= player.y ||
      action.y >= player.y + player.height).toBe(true)
  }
  await pick(page).click()
  await expect(page.locator('iframe[title="My clips"]')).toHaveCount(0)
  expect(await clipActions(page)).toEqual(['open created', 'open created', 'Share River at dawn', landscape])
  expect(await video!.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
  expect(await stored(page)).toEqual({ local: { 'tally.reconnect': '1' }, tab: {} })
})

test('the signed-out page and a declined list read do not open a creator document', async ({ page }) => {
  await setup(page, 'guest')
  await expect(page.getByRole('button', { name: 'Sign in to see your clips' })).toBeVisible()
  expect(await clipActions(page)).toEqual([])
  await page.evaluate(() => Reflect.set(window, 'clipMode', 'denied-storage'))
  await button(page, 'Sign in to see your clips').click()
  await expect(page.getByText('Twitch access declined.')).toBeVisible()
  await expect(page.locator('iframe[title="My clips"]')).toHaveCount(0)
  expect(await clipActions(page)).toEqual([])
})

test('the mini player can still move and resize beside My clips', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await setup(page, 'open', '/#/live/lake', 'build')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await button(page, 'User menu').click()
  await page.getByRole('link', { name: 'My clips' }).click()
  await expect(options(page)).toBeVisible()
  const mini = page.getByRole('complementary', { name: 'Mini player' })
  const initial = (await mini.boundingBox())!
  const grip = (await button(page, 'Move mini player').boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(32, grip.y + grip.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => (await mini.boundingBox())!.x).toBeLessThan(initial.x / 2)
  await mini.getByRole('slider', { name: 'Resize mini player' }).press('ArrowLeft')
  await expect(mini).toHaveCSS('width', initial.width + 40 + 'px')
  await options(page).click()
  await expect(pick(page)).toBeVisible()
  const box = (await mini.boundingBox())!
  const action = (await pick(page).boundingBox())!
  expect(action.x >= box.x + box.width || action.y + action.height <= box.y).toBe(true)
})

test('a narrow creator library switches to an empty tab and cancels pending permission', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await setup(page, 'pending')
  await options(page).click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'resolveOffer'))).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await page.getByRole('link', { name: 'Clips of My Channel' }).click()
  await page.evaluate(() => Reflect.get(window, 'resolveOffer')())
  await expect(page.getByText('No clips.')).toBeVisible()
  await expect(page.locator('iframe[title="My clips"]')).toHaveCount(0)
  expect(await clipActions(page)).toEqual(['open created', 'open created', 'open channel'])
})

test('resting on the channel of a clip shows who it is', async ({ page }) => {
  await setup(page)
  await page.route('https://gql.twitch.tv/gql', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' },
    json: { data: { user: { login: 'lake', displayName: 'The Lake' } } },
  }))
  await page.locator('.clip-rows').getByText('lake', { exact: true }).first().hover()
  await expect(page.getByRole('dialog', { name: 'The Lake' })).toBeVisible()
})

test('an empty hidden dashboard dialog leaves the selected format available', async ({ page }) => {
  await setup(page, 'hidden-dialog')
  await options(page).click()
  await expect(pick(page)).toBeVisible()
  await pick(page).click()
  await expect.poll(() => clipActions(page)).toEqual(['open created', 'open created', 'Share River at dawn', landscape])
})

test('a clip with a portrait version offers both, and the chosen one is downloaded', async ({ page }) => {
  await setup(page, 'portrait')
  await options(page).click()
  await expect(pick(page)).toBeVisible()
  await button(page, 'Download Portrait').click()
  await expect.poll(() => clipActions(page)).toEqual(['open created', 'open created', 'Share River at dawn', '縦画面バージョンをダウンロード'])
})

for (const mode of ['wrong-host', 'ambiguous', 'two-dialogs', 'denied-interaction']) {
  test('the manager refuses a missing or ambiguous download (' + mode + ')', async ({ page }) => {
    await setup(page, mode)
    await options(page).click()
    await expect(page.getByText(mode === 'denied-interaction' ? 'Twitch access declined.' : 'Download unavailable.')).toBeVisible()
    await expect(pick(page)).toHaveCount(0)
    await expect(page.locator('iframe[title="My clips"]')).toHaveCount(0)
    expect(await clipActions(page)).toEqual(['open created', 'open created', ...mode === 'denied-interaction' ? [] : ['Share River at dawn']])
  })
}

for (const event of ['expireOffer', 'removeOffer']) {
  test('changing the active page or withdrawing the offer cancels the download (' + event + ')', async ({ page }) => {
    await setup(page)
    await options(page).click()
    await expect(pick(page)).toBeVisible()
    await page.evaluate(event => Reflect.get(window, event)(), event)
    await pick(page).click()
    await expect(page.getByText('Download unavailable.')).toBeVisible()
    await expect(page.locator('iframe[title="My clips"]')).toHaveCount(0)
    expect(await clipActions(page)).toEqual(['open created', 'open created', 'Share River at dawn'])
  })
}
