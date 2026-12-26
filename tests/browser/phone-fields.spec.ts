import { expect, test } from '@playwright/test'
import { button, open } from './chat-fixture'

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('no field has letters so small that Safari enlarges the page for them, nor does it enlarge texts', async ({ page }) => {
    await open(page)
    await expect(page.locator('html')).toHaveCSS('text-size-adjust', '100%')
    for (const [opener, label, done] of [
      ['Search', 'Channel or Twitch link', 'Cancel search'],
      ['Chat settings', 'Highlight words', 'Done'],
      ['Watch together', 'Invite link or code', 'Close'],
    ] as const) {
      await button(page, opener).tap()
      const field = page.getByLabel(label)
      await expect(field).toBeVisible()
      await expect(field).toHaveCSS('font-size', '16px')
      await button(page, done).tap()
    }
  })
})

test('a field on a computer keeps its own size', async ({ page }) => {
  await open(page)
  await expect(page.getByLabel('Channel or Twitch link')).toHaveCSS('font-size', '13px')
})
