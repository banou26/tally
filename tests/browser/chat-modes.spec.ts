import { expect, test, type Page } from '@playwright/test'
import { open as connected, writes } from './chat-fixture'
import { serve } from './fixture'

const open = async (page: Page) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'channelPage', true)
  })
  let push: (line: string) => void
  let joins = 0
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, ws => {
    push = line => ws.send(line + '\r\n')
    ws.onMessage(command => {
      const line = String(command)
      if (line.startsWith('NICK')) push(':tmi.twitch.tv 001 guest :ready')
      if (line.startsWith('JOIN')) {
        const modes = ++joins === 1 ? ';followers-only=0;slow=0' : ''
        push('@room-id=1' + modes + ' :tmi.twitch.tv ROOMSTATE ' + line.slice(5).trim())
      }
    })
  })
  await page.goto('/#/live/twitchdev')
  await expect(page.getByText('Sign in to chat', { exact: true })).toBeVisible()
  const chat = page.getByRole('complementary', { name: 'Stream chat' })
  const notice = chat.getByRole('status', { name: 'Chat modes' })
  await expect(notice).toHaveText('Followers-only chat', { timeout: 1500 })
  return { chat, notice, push: (line: string) => push(line), joins: () => joins }
}

test('a small centered chat mode control previews limits on hover and opens details on request', async ({ page }) => {
  const { notice, push } = await open(page)
  const trigger = page.getByRole('button', { name: 'Chat modes' })
  const details = page.getByRole('region', { name: 'Chat mode details' })
  const input = page.getByLabel('Chat draft')
  const entry = page.locator('.draft')
  await input.fill('Still here')
  await expect(input).toHaveAccessibleDescription('Followers-only chat')
  await expect(trigger).toHaveText('Followers only')
  const first = (await trigger.boundingBox())!
  const field = (await entry.boundingBox())!
  expect(first.x + first.width / 2).toBeCloseTo(field.x + field.width / 2, 0)
  expect(first.width).toBeLessThan(field.width * .8)
  expect(first.y + first.height).toBeLessThanOrEqual(field.y)
  expect(first.height).toBeLessThanOrEqual(30)
  push('@slow=8 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toHaveText('Followers-only chat · Slow mode (8s)')
  push('@followers-only=10 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toHaveText('Followers-only chat · 10 min minimum · Slow mode (8s)')
  await expect(trigger).not.toContainText('10 min')
  await expect(details).toHaveCount(0)
  await trigger.hover()
  await expect(page.getByRole('tooltip')).toHaveText('Followers only · 10 min · Slow mode · 8s')
  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await expect(details).toContainText('10 min minimum')
  await expect(details).toContainText('Slow mode (8s)')
  await trigger.press('Escape')
  await expect(details).toHaveCount(0)
  await expect(input).toHaveValue('Still here')
  await input.focus()
  push('@followers-only=none;slow=0 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toHaveText('Followers-only chat · 10 min minimum')
  push('@followers-only=-1 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toHaveCount(0)
  await expect(input).toHaveAccessibleDescription('')
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Still here')
})

test('reply context stays above the mode button and chat input with keyboard controls', async ({ page }) => {
  const { draft, log, push } = await connected(page)
  push('@followers-only=10 :tmi.twitch.tv ROOMSTATE #lake')
  await draft.fill('My answer')
  await log.locator('.normal').first().hover()
  await page.getByRole('button', { name: 'Reply to @river' }).click()
  const control = page.getByRole('button', { name: 'Chat modes' })
  await expect(control).toBeVisible()
  for (const width of [1280, 390, 280]) {
    await page.setViewportSize({ width, height: 830 })
    const reply = (await page.locator('.reply-to').boundingBox())!
    const mode = (await control.boundingBox())!
    const field = (await page.locator('.draft').boundingBox())!
    expect(reply.y + reply.height).toBeLessThanOrEqual(mode.y + 1)
    expect(mode.y + mode.height).toBeLessThanOrEqual(field.y + 1)
    expect(mode.x + mode.width / 2).toBeCloseTo(field.x + field.width / 2, 0)
  }
  await control.press('Enter')
  await expect(page.getByRole('region', { name: 'Chat mode details' })).toBeVisible()
  await control.press('Escape')
  await expect(page.locator('.reply-to')).toBeVisible()
  await expect(draft).toHaveValue('My answer')
  expect(await writes(page)).toEqual([])
})

test.describe('touch chat mode details', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 680 } })
  test('tapping shows all restrictions and returning to the draft dismisses them', async ({ page }) => {
    const { push } = await open(page)
    const trigger = page.getByRole('button', { name: 'Chat modes' })
    const details = page.getByRole('region', { name: 'Chat mode details' })
    push('@followers-only=10;emote-only=1;subs-only=1;slow=12;r9k=1 :tmi.twitch.tv ROOMSTATE #twitchdev')
    await expect(trigger).toContainText('+4')
    await trigger.tap()
    await expect(details).toContainText('10 min minimum')
    await expect(details).toContainText('Slow mode (12s)')
    await expect(details).toBeInViewport({ ratio: 1 })
    await page.getByLabel('Chat draft').tap()
    await expect(details).toHaveCount(0)
    await expect(page.getByRole('tooltip')).toHaveCount(0)
  })
})

test('a new connection and a different channel cannot inherit the last room’s modes', async ({ page }) => {
  const { notice, push, joins } = await open(page)
  push(':tmi.twitch.tv RECONNECT')
  await expect(notice).toHaveCount(0, { timeout: 700 })
  await expect.poll(joins).toBe(2)
  await expect(page.getByText('Sign in to chat', { exact: true })).toBeVisible()
  await expect(notice).toHaveCount(0)
  push('@followers-only=120 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toHaveText('Followers-only chat · 2 hr minimum')
  await page.evaluate(() => { location.hash = '#/live/second' })
  await expect.poll(joins).toBe(3)
  await expect(notice).toHaveCount(0)
})

test('the phone layout keeps the sign-in state, balances and anonymous controls independent of room mode', async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 730 })
  const { chat, notice, push } = await open(page)
  await page.getByText('Sign in to chat', { exact: true }).click()
  const input = page.getByLabel('Message', { exact: true })
  await input.fill('Keep editing')
  await expect(chat.getByTitle('Bits balance')).toBeVisible()
  await expect(chat.getByTitle('Channel Points balance')).toBeVisible()
  push('@followers-only=1;emote-only=1;subs-only=1;slow=12;r9k=1 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toContainText('Followers-only chat · 1 min minimum')
  await expect(notice).toContainText('Subscribers-only chat')
  await expect(notice).toContainText('Emote-only chat')
  await expect(notice).toContainText('Unique chat')
  await expect(input).toHaveAccessibleDescription(/Slow mode \(12s\)/)
  await expect(input).toHaveValue('Keep editing')
  await expect(chat.getByRole('button', { name: 'Chat', exact: true })).toBeEnabled()
  expect(await chat.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await chat.getByRole('button', { name: 'Chat settings' }).click()
  await page.getByLabel('Anonymous chat').check()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(chat.getByText('Anonymous chat')).toBeVisible()
  await expect(input).toHaveCount(0)
  await expect(chat.getByTitle('Bits balance')).toHaveCount(0)
  await expect(notice).toBeVisible()
  push('@followers-only=-1;emote-only=0;subs-only=0;slow=0;r9k=0 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toHaveCount(0)
})
