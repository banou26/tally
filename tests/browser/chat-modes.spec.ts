import { expect, test, type Page } from '@playwright/test'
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

test('the followers-only notice touches the composer and updates in place without changing the draft', async ({ page }) => {
  const { notice, push } = await open(page)
  const input = page.getByLabel('Chat draft')
  const entry = page.locator('.draft')
  await input.fill('Still here')
  await expect(input).toHaveAccessibleDescription('Followers-only chat')
  const first = (await notice.boundingBox())!
  const field = (await entry.boundingBox())!
  expect(first.x).toBeCloseTo(field.x, 0)
  expect(first.width).toBeCloseTo(field.width, 0)
  expect(first.y + first.height).toBeCloseTo(field.y, 0)
  expect(first.height).toBeLessThanOrEqual(38)
  push('@slow=8 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toHaveText('Followers-only chat · Slow mode (8s)')
  push('@followers-only=10 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toHaveText('Followers-only chat · 10 min minimum · Slow mode (8s)')
  push('@followers-only=none;slow=0 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toHaveText('Followers-only chat · 10 min minimum')
  push('@followers-only=-1 :tmi.twitch.tv ROOMSTATE #twitchdev')
  await expect(notice).toHaveCount(0)
  await expect(input).toHaveAccessibleDescription('')
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Still here')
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
