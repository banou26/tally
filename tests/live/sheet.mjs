import { expect } from '@playwright/test'

const open = page => page.frames().find(frame => frame.url().startsWith('chrome-extension:') && frame.parentFrame())

/** Whether the FKN extension asks something right now. */
export const asks = async page => !!await open(page)?.getByText('Session', { exact: true }).isVisible().catch(() => false)

/** Says yes to the FKN extension for this session, if its question has all of these words. */
export const allow = async (page, ...words) => {
  await expect.poll(() => asks(page), { timeout: 15_000 }).toBe(true)
  const sheet = open(page)
  const text = await sheet.locator('body').innerText()
  for (const word of words) expect(text).toContain(word)
  await sheet.getByText('Session', { exact: true }).click()
  await sheet.getByRole('button', { name: 'Allow for session', exact: true }).click()
}
