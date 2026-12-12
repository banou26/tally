import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { serve } from './fixture'

const enter = async (page: Page, community = true) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'fixtureReturning', true))
  if (community) await page.route('https://api.betterttv.net/3/cached/emotes/global', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' },
    json: [{ id: 'one', code: 'Wave' }, { id: 'two', code: 'Watch' }],
  }))
  let push: (line: string) => void
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, ws => {
    push = line => ws.send(line + '\r\n')
    ws.onMessage(message => {
      if (String(message).startsWith('NICK')) push(':tmi.twitch.tv 001 guest :ready')
      if (String(message).startsWith('JOIN')) push('@room-id=1 :tmi.twitch.tv ROOMSTATE #twitchdev')
    })
  })
  await page.goto('/#/live/twitchdev')
  await page.getByText('Sign in to chat', { exact: true }).click()
  const input = page.getByLabel('Message', { exact: true })
  await expect(input).toBeVisible()
  return { input, push: (line: string) => push(line) }
}

test('Tab considers emotes before names, reverses, cancels and lets focus leave', async ({ page }) => {
  const { input, push } = await enter(page)
  push('@id=one;display-name=Wallace :wallace!w@w PRIVMSG #twitchdev :Wave')
  await expect(page.getByRole('log').getByAltText('Wave')).toBeVisible()
  await input.fill('hi wa')
  await input.press('Tab')
  await expect(input).toHaveValue('hi Wave ')
  await input.press('Tab')
  await expect(input).toHaveValue('hi Watch ')
  await input.press('Tab')
  await expect(input).toHaveValue('hi Wallace ')
  await input.press('Shift+Tab')
  await expect(input).toHaveValue('hi Watch ')
  await input.press('Escape')
  await expect(input).toHaveValue('hi wa')
  await input.fill('@wa')
  await input.press('Tab')
  await expect(input).toHaveValue('@Wallace ')
  await input.press('Tab')
  await expect(page.getByRole('button', { name: 'Choose emote' })).toBeFocused()
  await input.fill('🎨 :wa world')
  await input.evaluate((field: HTMLInputElement) => field.setSelectionRange(6, 6))
  await input.press('Tab')
  await expect(input).toHaveValue('🎨 Wave world')
  await input.press('Tab')
  await expect(input).toHaveValue('🎨 Watch world')
  await input.press('Tab')
  await expect(page.getByRole('button', { name: 'Choose emote' })).toBeFocused()
})

test('a native Twitch span appears in the picker without community providers and leaves when removed', async ({ page }) => {
  const { input, push } = await enter(page, false)
  push('@id=one;display-name=Sky;emotes=25:2-6 :sky!s@s PRIVMSG #twitchdev :🎨 Kappa')
  await expect(page.getByRole('log').getByAltText('Kappa')).toHaveAttribute('src', /emoticons\/v2\/25\//)
  const choose = page.getByRole('button', { name: 'Choose emote' })
  await choose.click()
  await page.getByLabel('Search emotes').fill('kapp')
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('Kappa ')
  await expect(input).toBeFocused()
  await input.fill('ka')
  await input.press('Tab')
  await expect(input).toHaveValue('Kappa ')
  push('@target-msg-id=one :tmi.twitch.tv CLEARMSG #twitchdev :Kappa')
  await expect(page.getByRole('log')).toContainText('Removed')
  await expect(choose).toHaveCount(0)
})
