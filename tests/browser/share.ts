import { expect } from '@playwright/test'
import type { FrameLocator, Page } from '@playwright/test'

/** Exercise the real copy fallback in both the site and the FKN document. */
export const expectTallyLink = async (app: Page | FrameLocator, path: string) => {
  await app.locator('body').evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }) && true)
  await app.getByRole('button', { name: 'Share', exact: true }).click()
  await app.getByRole('button', { name: 'Copy Tally link', exact: true }).click()
  const field = app.getByRole('textbox', { name: 'Share link' })
  await expect(field).toHaveValue('https://tally.fkn.app/' + (path.startsWith('live/') ? path.slice(5) : '#/' + path))
  await field.press('Escape')
  await expect(app.locator('a[href*="twitch.tv"]')).toHaveCount(0)
}
