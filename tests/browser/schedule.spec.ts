import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

test.use({ timezoneId: 'Europe/Paris', viewport: { width: 1440, height: 1024 } })
const start = '2026-12-20T23:00:00.000Z'
const nextStart = '2026-12-27T23:00:00.000Z'
const now = '2026-12-21T11:00:00.000Z'
const show = (day: number, hour: number, title: string, duration = 3) => ({
  title, startAt: new Date(Date.UTC(2026, 11, day, hour)).toISOString(),
  endAt: new Date(Date.UTC(2026, 11, day, hour + duration)).toISOString(), categories: [{ name: 'Art', slug: 'art' }],
})
const week = [
  show(21, 9, 'Morning show', 4), show(21, 17, 'Evening show'),
  { ...show(24, 10, 'Day off'), isCancelled: true },
  show(25, 22, 'Night shift', 3),
]
const open = async (page: Page, live = true, fail = false) => {
  await serve(page, 'dist')
  await page.clock.install({ time: new Date(now) })
  await page.addInitScript(() => {
    Object.assign(window, { catalogPage: true, channelPage: true })
  })
  const queries: { start: string, offset: number }[] = []
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID,Content-Type' }
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = request.postDataJSON()
    const user = { id: '71', login: 'studio', displayName: 'Studio', stream: live ? {
      type: 'live', isMature: true, title: 'Live now', createdAt: '2026-12-21T08:55:00Z',
      viewersCount: 2478, game: { displayName: 'Art', slug: 'art' },
    } : null }
    if (query.includes('query TallySchedule(')) {
      expect(request.headers().cookie).toBeUndefined()
      expect(request.headers().authorization).toBeUndefined()
      queries.push({ start: variables.start, offset: variables.offset })
      if (fail && queries.length === 1) return route.fulfill({ status: 503, headers, body: 'Unavailable' })
      const segments = !variables.start || variables.start === start ? week :
        variables.start === nextStart ? [show(28, 16, 'Next week')] : []
      return route.fulfill({ headers, json: { data: { user: { ...user, channel: { schedule: { segments } } } } } })
    }
    return route.fulfill({ headers, json: { data: { user } } })
  })
  await page.goto('/#/channel/studio/schedule')
  return queries
}

test('weekly schedule shows seven local days, a live progress card, reminders and navigation', async ({ page }) => {
  const queries = await open(page)
  const schedule = page.getByRole('region', { name: 'Weekly schedule' })
  await expect(schedule).toBeVisible()
  await expect(schedule.locator('.schedule-day')).toHaveCount(7)
  await expect(schedule).toContainText('GMT+1')
  const calendar = schedule.getByRole('link', { name: 'Add to calendar' })
  await expect(calendar).toHaveAttribute('href', 'https://api.twitch.tv/helix/schedule/icalendar?broadcaster_id=71')
  await expect(calendar).toHaveAttribute('target', '_blank')
  const progress = schedule.getByRole('progressbar', { name: 'Scheduled time elapsed' })
  await expect(progress).toHaveAttribute('aria-valuenow', '50')
  const live = schedule.getByRole('link', { name: /Live now/ })
  await expect(live).toContainText('2.5K')
  await expect(live).toHaveAttribute('href', '#/live/studio')
  await expect(schedule.getByText('Night shift', { exact: true })).toHaveCount(2)
  await expect(schedule.getByText('Canceled', { exact: true })).toBeVisible()
  await expect(schedule.locator('.schedule-day').nth(3).getByRole('button')).toHaveCount(0)
  const evening = schedule.locator('.schedule-day').first().getByRole('button', { name: 'Remind me' })
  await evening.click()
  await page.clock.fastForward(15 * 60_000)
  await expect(progress).toHaveAttribute('aria-valuenow', '56')
  await schedule.getByRole('button', { name: 'Next week' }).click()
  await expect(schedule.getByText('Next week', { exact: true })).toBeVisible()
  await expect(progress).toHaveCount(0)
  await schedule.getByRole('button', { name: 'Today' }).click()
  await expect(schedule.getByRole('button', { name: 'Reminder on' })).toBeVisible()
  await schedule.getByLabel('Go to date').fill('2026-12-31')
  await expect(schedule.getByText('Next week', { exact: true })).toBeVisible()
  await schedule.getByRole('button', { name: 'Previous week' }).click()
  await expect(progress).toBeVisible()
  expect(queries[0]).toEqual({ start, offset: 60 })
  expect(queries).toContainEqual({ start: nextStart, offset: 60 })
  await expect(page.locator('video.main-video')).toHaveCount(0)
})

test('an open schedule switches to the new week at local midnight on Monday', async ({ page }) => {
  const queries = await open(page, false)
  const schedule = page.getByRole('region', { name: 'Weekly schedule' })
  await expect(schedule.getByText('Morning show')).toBeVisible()
  await page.clock.fastForward(Date.parse(nextStart) - Date.parse(now) - 60_000)
  await expect(schedule.getByLabel('Go to date')).toHaveValue('2026-12-21')
  await expect(schedule.getByText('Next week', { exact: true })).toHaveCount(0)
  await page.clock.fastForward(60_000)
  await expect(schedule.getByText('Next week', { exact: true })).toBeVisible()
  await expect(schedule.getByRole('button', { name: 'Remind me' })).toBeVisible()
  expect(queries.at(-1)).toEqual({ start: nextStart, offset: 60 })
})

test('a failed schedule can be retried and an empty week keeps the date controls available', async ({ page }) => {
  await open(page, false, true)
  const schedule = page.getByRole('region', { name: 'Weekly schedule' })
  await schedule.getByRole('button', { name: 'Retry' }).click()
  await expect(schedule.getByText('Morning show')).toBeVisible()
  await schedule.getByRole('button', { name: 'Previous week' }).click()
  await expect(schedule.getByText('No broadcasts scheduled this week.')).toBeVisible()
  await expect(schedule.getByRole('link', { name: 'Add to calendar' })).toHaveCount(0)
  await expect(schedule.getByText('Morning show')).toHaveCount(0)
  await schedule.getByRole('button', { name: 'Today' }).click()
  await expect(schedule.getByText('Morning show')).toBeVisible()
})

test('changing weeks across daylight saving time keeps Monday at local midnight', async ({ page }) => {
  const queries = await open(page, false)
  const schedule = page.getByRole('region', { name: 'Weekly schedule' })
  await schedule.getByLabel('Go to date').fill('2027-03-28')
  await expect.poll(() => queries.at(-1)).toEqual({ start: '2027-03-21T23:00:00.000Z', offset: 60 })
  await schedule.getByRole('button', { name: 'Next week' }).click()
  await expect.poll(() => queries.at(-1)).toEqual({ start: '2027-03-28T22:00:00.000Z', offset: 120 })
})

test('an offline schedule has no false live card, fits phones and keeps both days of an overnight show', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await open(page, false)
  const schedule = page.getByRole('region', { name: 'Weekly schedule' })
  await expect(schedule.getByText('Morning show')).toBeVisible()
  await expect(schedule.getByRole('progressbar')).toHaveCount(0)
  await expect(schedule.getByText('Night shift', { exact: true })).toHaveCount(2)
  const scroller = schedule.locator('.week-scroll')
  await expect(scroller).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  expect(await scroller.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const cards = schedule.locator('.schedule-day').first().locator('.week-card')
  expect(await cards.evaluateAll(nodes => nodes[1]!.getBoundingClientRect().top >= nodes[0]!.getBoundingClientRect().bottom)).toBe(true)
  await expect(schedule.locator('.schedule-day').first().locator('time').first()).toBeInViewport()
})
