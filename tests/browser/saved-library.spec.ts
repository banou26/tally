import { expect, test, type Page } from '@playwright/test'
import { saved, serve } from './fixture'

const open = async (page: Page, path: string, items: object) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await saved(page, items)
  await page.goto(path)
}
const kept = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('tally.library')!)[''])

test('a live channel without a title does not get the one of an earlier stream', async ({ page }) => {
  await open(page, '/#/live/studio', { 'history/live/studio': { at: 5, value: {
    title: 'Three days ago', thumbnail: '', name: 'Studio', channel: 'studio', game: 'Sailing',
  } } })
  await expect.poll(async () => (await kept(page))['history/live/studio'].at).toBeGreaterThan(5)
  await page.evaluate(() => { location.hash = '#/library/history' })
  await expect(page.locator('main .media-card .tile')).toHaveAttribute('href', '#/live/studio')
  for (const place of ['main .media-card', '.watch.mini']) await expect(page.locator(place)).not.toContainText(/Three days ago|Sailing/)
})

test('a reminder goes once its stream plays', async ({ page }) => {
  const [due, next] = [Date.now() - 60_000, Date.now() + 3_600_000]
  const reminder = (starts: number, title: string) => ({ ['reminder/lake/' + starts]: { at: 5, value: { name: 'Lake', title } } })
  await open(page, '/#/library', { ...reminder(due, 'Painting'), ...reminder(next, 'Drawing') })
  const bell = page.getByRole('button', { name: 'My notifications', exact: true })
  for (const [title, path] of [['Drawing', /#\/channel\/lake\/schedule$/], ['Painting', /lake$/]] as const) {
    await bell.click()
    await page.getByRole('dialog', { name: 'Notifications' }).getByRole('link', { name: title }).click()
    await expect(page).toHaveURL(path)
  }
  await expect.poll(async () => (await kept(page))['reminder/lake/' + due]).toEqual({ at: expect.any(Number) })
  expect(await kept(page)).toMatchObject({ ['reminder/lake/' + next]: { value: { title: 'Drawing' } } })
})

test('a followed category that Twitch no longer has can still be unfollowed', async ({ page }) => {
  await open(page, '/#/library', { 'category/old-name': { at: 5, value: { name: 'Old name', cover: '', tags: [] } } })
  let answer = () => {}
  const answered = new Promise<void>(done => { answer = done })
  await page.route('https://gql.twitch.tv/gql', async route => { await answered; await route.abort() })
  await page.evaluate(() => { location.hash = '#/directory/game/old-name' })
  await expect(page.locator('.game-heading.shimmer')).toBeVisible()
  const following = page.getByRole('button', { name: 'Following', exact: true })
  await expect(following).toHaveCount(0)
  answer()
  await expect(page.getByText('Couldn’t load this list.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Old name' })).toBeVisible()
  await following.click()
  await expect.poll(() => kept(page)).toEqual({ 'category/old-name': { at: expect.any(Number) } })
})

test('moments from two recordings of a channel can be told apart', async ({ page }) => {
  const moment = (id: number, label: string, title: string) => ({ ['moment/video/' + id + '/' + id]: { at: id, value: {
    label, time: 40, end: 43, entry: { title, thumbnail: '', name: 'Studio', channel: 'studio' },
  } } })
  await open(page, '/#/library/moments', { ...moment(321, 'A bird', 'Morning Sketch'), ...moment(322, '0:40 to 0:43', 'Evening Sketch') })
  await expect(page.locator('.marker-action small')).toHaveText(['Studio · Evening Sketch', '0:40 to 0:43 · Studio · Morning Sketch'])
})
