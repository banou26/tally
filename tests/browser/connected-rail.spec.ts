import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { serve } from './fixture'

const card = (login: string, name: string, viewers: string, game = 'Art') => `<article>
  <a data-a-target="preview-card-image-link" href="/${login}">
    <img src="https://static-cdn.jtvnw.net/preview.jpg" alt="">
    <span class="tw-media-card-stat">${viewers}</span>
  </a>
  <h4 title="Sketchbook">Sketchbook</h4>
  <p data-a-target="preview-card-channel-link">${name}</p>
  <a data-a-target="preview-card-game-link">${game}</a>
</article>`

const connect = async (page: Page) => {
  await page.setViewportSize({ width: 1574, height: 1253 })
  await serve(page, 'dist')
  const common = card('paint', 'Paint', '110 viewers')
  const follows = [common, card('clay', 'Clay', '1.2K viewers'), card('ink', 'Ink', '950 viewers'),
    card('studio', 'Studio', ''), card('water', 'Watercolor'.repeat(5), '400 viewers', 'Painting '.repeat(7)),
    ...Array.from({ length: 8 }, (_, i) => card('lake' + i, 'Lake' + i, '20 viewers'))]
  const live = [common, ...Array.from({ length: 7 }, (_, i) => card('forest' + i, 'Forest' + i, '60 viewers'))]
  await page.addInitScript(pages => {
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'channelPage', true)
    Reflect.set(window, 'fixturePages', pages)
  }, { '/directory/all': live.join(''), '/directory/following/live': follows.join('') })
  await page.goto('/#/directory/all')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const rail = page.getByRole('navigation', { name: 'Channels', exact: true })
  const followed = rail.getByRole('region', { name: 'Followed Channels' })
  const channels = rail.getByRole('region', { name: 'Live Channels' })
  await expect(channels.locator('.rail-row').first()).toBeVisible()
  return { rail, followed, channels }
}

test('the signed-in rail uses compact rows and independent followed and live sections', async ({ page }) => {
  const { rail, followed, channels } = await connect(page)
  await expect(followed.getByRole('link', { name: 'Followed Channels' })).toHaveAttribute('href', '#/following')
  await expect(followed.locator('.rail-row')).toHaveCount(0)
  await page.evaluate(() => { location.hash = '#/following/live' })
  const rows = followed.locator('.rail-row')
  await expect(rows).toHaveCount(12)
  await expect(channels.locator('.rail-row')).toHaveCount(6)
  await expect(rail.locator('[href="#/live/paint"]')).toHaveCount(1)
  await expect(rail).toHaveCSS('width', '240px')
  await expect(rail.getByRole('heading', { name: 'For You' })).toHaveCSS('font-size', '18px')
  await expect(rows.first()).toHaveCSS('height', '45px')
  await expect(rows.first().locator('small')).toHaveCSS('font-size', '14px')
  expect(await rows.first().locator('.avatar').boundingBox()).toMatchObject({ x: 12, width: 30, height: 30 })
  expect((await rows.first().locator('strong').boundingBox())!.x).toBe(50)
  expect(await rail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await followed.getByRole('button', { name: 'Show More' }).click()
  await expect(rows).toHaveCount(13)
  await expect(channels.locator('.rail-row')).toHaveCount(6)
  await channels.getByRole('button', { name: 'Show More' }).click()
  await followed.getByRole('button', { name: 'Show Less' }).click()
  await expect(rows).toHaveCount(12)
  await expect(channels.locator('.rail-row')).toHaveCount(7)
})

test('keyboard sorting affects only the followed rail and keeps the playing channel selected', async ({ page, browserName }) => {
  const { rail, followed } = await connect(page)
  await page.evaluate(() => { location.hash = '#/following/live' })
  const first = followed.locator('.rail-row').first()
  await expect(first).toContainText('Paint')
  const sort = followed.getByRole('button', { name: 'Sort followed channels' })
  await sort.press('Enter', { timeout: 1800 })
  const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
  await page.keyboard.press(tab)
  await page.keyboard.press(tab)
  const viewers = followed.getByRole('button', { name: 'Viewers (high to low)' })
  await expect(viewers).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(sort).toBeFocused()
  await expect(first).toContainText('Clay')
  await expect(followed.locator('.rail-row').nth(1)).toContainText('Ink')
  await expect(page.locator('main .tile').first()).toContainText('Paint')
  await first.click()
  await expect(page.locator('.player video')).toHaveJSProperty('paused', false)
  await expect(first).toHaveAttribute('aria-current', 'page')
  await rail.getByRole('button', { name: 'Collapse sidebar' }).click()
  await first.hover()
  await expect(rail.getByRole('tooltip')).toContainText('Clay')
  await page.keyboard.press('Escape')
  await expect(rail.getByRole('tooltip')).toHaveCount(0)
  await rail.getByRole('button', { name: 'Expand sidebar' }).click()
  await expect(first).toContainText('Clay')
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['clay'])
})

test('a followed channel outside the first twelve stays reachable while playing', async ({ page }) => {
  const { followed } = await connect(page)
  await page.evaluate(() => { location.hash = '#/following/live' })
  await followed.getByRole('button', { name: 'Show More' }).click()
  const selected = followed.locator('.rail-row[href="#/live/lake7"]')
  await selected.click()
  await expect(page.locator('.player video')).toHaveJSProperty('paused', false)
  await followed.getByRole('button', { name: 'Show Less' }).click()
  await expect(selected).toHaveAttribute('aria-current', 'page', { timeout: 1500 })
  await expect(followed.locator('.rail-row')).toHaveCount(12)
  await followed.getByRole('button', { name: 'Show More' }).click()
  await expect(followed.locator('.rail-row')).toHaveCount(13)
  await expect(selected).toHaveCount(1)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['lake7'])
})
