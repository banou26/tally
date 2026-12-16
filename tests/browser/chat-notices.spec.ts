import { expect, test, type Page } from '@playwright/test'
import { button, open, writes } from './chat-fixture'

const prepare = async (page: Page, command: string) => {
  const { draft, push } = await open(page, { mod: true })
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => {
      if (name === 'TallyShoutout') return { createShoutout: { error: null } }
      if (name === 'TallyAnnounce') return { sendAnnouncementMessage: { error: null } }
    }
  })
  await draft.fill(command)
  await draft.press('Enter')
  const panel = page.getByRole('dialog', { name: 'Moderation' })
  await expect(panel).toBeVisible({ timeout: 1800 })
  return { panel, push }
}

test('a shoutout names the other channel and the room before sending once', async ({ page }) => {
  const { panel, push } = await prepare(page, '/shoutout @River')
  const target = panel.getByLabel('Channel', { exact: true })
  await expect(target).toHaveValue('river')
  for (const invalid of ['viewer', 'Lake', 'one two', 'channel/other']) {
    await target.fill(invalid)
    await expect(button(page, 'Review')).toBeDisabled()
  }
  await target.fill('@Moss')
  push('@target-msg-id=abc :tmi.twitch.tv CLEARMSG #lake :Kappa')
  await expect(page.getByRole('log')).toContainText('Removed')
  await button(page, 'Review').click()
  await expect(panel).toContainText('Shoutout @moss in #lake?')
  expect(await writes(page)).toEqual([])
  await button(page, 'Confirm shoutout').click()
  await expect(panel).toHaveCount(0)
  expect(await writes(page)).toMatchObject([{ name: 'TallyShoutout', variables: {
    input: { channelLogin: 'lake', callerLogin: 'viewer', targetLogin: 'moss' },
  } }])
  expect(await page.evaluate(() => Reflect.get(window, 'framePaths').some((path: string) => path.includes('/chat')))).toBe(false)
})

test('the announcement review uses the final color and exact edited message', async ({ page }) => {
  const { panel } = await prepare(page, '/announcegreen Welcome back')
  const color = panel.getByLabel('Announcement color')
  await expect(color).toHaveValue('green')
  await expect(color.locator('option')).toHaveCount(5)
  await color.selectOption('orange')
  await panel.getByLabel('Announcement', { exact: true }).fill('Watch  together!')
  await button(page, 'Review').click()
  await expect(panel).toContainText('Announce in #lake?')
  await expect(panel).toContainText('Orange')
  await expect(panel.locator('.notice-head svg')).toHaveCSS('color', 'rgb(249, 115, 22)')
  await expect(panel.locator('blockquote')).toHaveText('Watch  together!')
  await button(page, 'Back').click()
  await color.selectOption('purple')
  await button(page, 'Review').click()
  await expect(panel).toContainText('Purple')
  expect(await writes(page)).toEqual([])
  await button(page, 'Confirm announcement').click()
  await expect(panel).toHaveCount(0)
  expect(await writes(page)).toMatchObject([{ name: 'TallyAnnounce', variables: {
    input: { channelID: '1', color: 'PURPLE', message: 'Watch  together!' },
  } }])
})

test('losing the moderator role during permission prevents a shoutout', async ({ page }) => {
  const { panel } = await prepare(page, '/shoutout Another')
  await button(page, 'Review').click()
  await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
  await button(page, 'Confirm shoutout').click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.mod = false
    Reflect.get(window, 'finishGrant')()
  })
  await expect(panel.getByRole('alert')).toBeVisible()
  expect(await writes(page)).toEqual([])
})

test('closing a pending review cancels the announcement before delivery', async ({ page }) => {
  const { panel } = await prepare(page, '/announcepurple Fixture only')
  await button(page, 'Review').click()
  await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
  await button(page, 'Confirm announcement').click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await page.evaluate(() => Reflect.get(window, 'finishGrant')())
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'chatOperations')
    .some((op: { name: string }) => op.name === 'TallyChatCheck'))).toBe(true)
  await expect(panel).toHaveCount(0)
  expect(await writes(page)).toEqual([])
})

test('a refused shoutout stays in the review and never becomes public text', async ({ page }) => {
  const { panel } = await prepare(page, '/shoutout Another')
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => {
      if (name === 'TallyShoutout') return { createShoutout: { error: 'MAX_SHOUTOUTS_REACHED' } }
    }
  })
  await button(page, 'Review').click()
  await button(page, 'Confirm shoutout').click()
  await expect(panel.getByRole('alert')).toContainText('Wait')
  await expect(button(page, 'Confirm shoutout')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await writes(page)).toMatchObject([{ name: 'TallyShoutout' }])
})

test('a viewer cannot turn a moderator shortcut into a chat message', async ({ page }) => {
  const { draft } = await open(page)
  for (const cmd of ['/shoutout river', '/announceblue Hello']) {
    await draft.fill(cmd)
    await draft.press('Enter')
    await expect(page.locator('.compose-feedback')).toContainText('Moderator access required.')
    await expect(draft).toHaveValue(cmd)
  }
  expect(await writes(page)).toEqual([])
  await expect(page.locator('.chat iframe')).toHaveCount(0)
})

test.describe('compact announcement review', () => {
  test.use({ viewport: { width: 320, height: 580 }, hasTouch: true })
  test('the color and review can be changed or dismissed by touch without sending', async ({ page }) => {
    const { panel } = await prepare(page, '/announceblue Good morning')
    await panel.getByLabel('Announcement color').selectOption('green')
    await panel.getByLabel('Announcement', { exact: true }).fill('Hello! '.repeat(69))
    await button(page, 'Review').tap()
    await expect(panel.locator('strong').last()).toBeFocused()
    await expect(panel.locator('strong').last()).toBeInViewport()
    await expect(panel.locator('.notice-head')).toHaveText('Green')
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await button(page, 'Back').tap()
    await expect(panel.getByLabel('Announcement color')).toHaveValue('green')
    await panel.getByRole('button', { name: 'Close', exact: true }).tap()
    await expect(panel).toHaveCount(0)
    expect(await writes(page)).toEqual([])
  })
})
