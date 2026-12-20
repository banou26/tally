import { expect, test } from '@playwright/test'
import { serve } from './fixture'

test('the partner badge belongs to the channel even when the broadcast is omitted from recommendations', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => { Object.assign(window, { catalogPage: true, channelPage: true }) })
  await page.route('https://gql.twitch.tv/gql', request => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID, Content-Type' }
    if (request.request().method() === 'OPTIONS') return request.fulfill({ headers, status: 204 })
    const { variables } = request.request().postDataJSON()
    const user = {
      login: variables.login, displayName: variables.login.toUpperCase(), roles: { isPartner: variables.login === 'studio' },
      stream: { type: 'live', isMature: true, title: 'Excluded broadcast', game: { slug: 'art' } },
    }
    return request.fulfill({ headers, json: { data: { user, users: [user] } } })
  })
  await page.goto('/studio')
  const heading = page.locator('.channel-copy h1')
  await expect(heading.getByRole('img', { name: 'Verified' })).toBeVisible({ timeout: 1800 })
  await expect(heading).toHaveText('STUDIO')
  await expect(page.getByText('Excluded broadcast')).toHaveCount(0)
  await page.keyboard.press('Alt+t')
  await page.getByRole('button', { name: 'Channel details' }).click()
  await expect(page.locator('.stream-overlay .verified')).toBeVisible()
  await page.keyboard.press('Escape')
  const input = page.getByRole('combobox', { name: 'Channel or Twitch link' })
  await input.fill('lake')
  await input.press('Enter')
  await expect(heading).toHaveText('LAKE')
  await expect(heading.getByRole('img', { name: 'Verified' })).toHaveCount(0)
  await expect(page.getByText('Excluded broadcast')).toHaveCount(0)
})
