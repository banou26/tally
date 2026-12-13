import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serve } from './fixture'

const connect = async (page: Page, clipboard: 'allow' | 'deny' | 'slow' = 'allow') => {
  await serve(page, 'dist')
  await page.addInitScript(mode => {
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'channelPage', true)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {
      if (mode === 'deny') throw new DOMException('Not allowed', 'NotAllowedError')
      if (mode === 'slow') return new Promise<void>(resolve => Reflect.set(window, 'finishCopy', resolve))
    } } })
  }, clipboard)
  await page.goto('/#/live/twitchdev')
  await page.getByText('Sign in to chat', { exact: true }).click()
  await expect(page.getByRole('button', { name: 'Chat identity' })).toBeVisible()
  const field = page.getByLabel('Message', { exact: true })
  await field.fill('Draft is still here')
  return field
}
const copy = (page: Page) => page.getByRole('button', { name: 'Copy and open Twitch chat' }).click()
const chat = (page: Page) => page.frameLocator('iframe[title="Twitch chat"]')
const back = (page: Page) => page.getByRole('button', { name: 'Tally', exact: true }).click()

test('waits for the composer and preserves the draft after a rejection in the simulated Twitch page', async ({ page }) => {
  const draft = await connect(page)
  const player = await page.locator('.player video').elementHandle()
  await page.evaluate(() => Reflect.set(window, 'delayChat', true))
  await copy(page)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'mountChat'))).toBe(true)
  await expect(page.getByText('Opening Twitch…')).toBeVisible({ timeout: 1200 })
  await page.evaluate(() => Reflect.get(window, 'mountChat')())
  await expect(page.getByText('Opening Twitch…')).toHaveCount(0)
  const input = chat(page).getByLabel('Chat on Twitch')
  await expect(input).toHaveValue('')
  expect(await page.evaluate(() => Reflect.get(window, 'testSends'))).toBeUndefined()
  await input.fill('Draft is still here')
  await chat(page).getByRole('button', { name: 'Send' }).click()
  await expect(chat(page).getByText('Message rejected')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'testSends'))).toBe(1)
  await back(page)
  await expect(draft).toHaveValue('Draft is still here')
  expect(await player?.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
})

test('a refused clipboard keeps the draft selected and offers the composer without another clipboard write', async ({ page }) => {
  const draft = await connect(page, 'deny')
  await copy(page)
  await expect(page.getByText(/Copy the draft/)).toBeVisible()
  await expect(draft).toBeFocused()
  expect(await draft.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!))).toBe('Draft is still here')
  await page.getByRole('button', { name: 'Open Twitch chat', exact: true }).click({ timeout: 1300 })
  await expect(chat(page).getByLabel('Chat on Twitch')).toBeVisible()
  await back(page)
  await expect(draft).toHaveValue('Draft is still here')
})

test('a slow clipboard response cannot open chat for an older draft', async ({ page }) => {
  const draft = await connect(page, 'slow')
  await copy(page)
  await draft.fill('Edited')
  await page.evaluate(() => Reflect.get(window, 'finishCopy')())
  await expect(page.getByRole('button', { name: 'Tally', exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 1400 })
  await expect(draft).toBeVisible()
  await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
})

test('a failed attachment can be retried and a pending editor is removed when the channel changes', async ({ page }) => {
  const draft = await connect(page)
  await page.evaluate(() => Reflect.set(window, 'fixtureDenied', true))
  await copy(page)
  const panel = page.getByRole('complementary', { name: 'Stream chat' })
  await expect(panel.getByText(/Couldn’t open Twitch/)).toBeVisible()
  await back(page)
  await expect(draft).toHaveValue('Draft is still here')
  await copy(page)
  await expect(panel.getByText(/Couldn’t open Twitch/)).toBeVisible()
  await page.evaluate(() => {
    Reflect.set(window, 'fixtureDenied', false)
    Reflect.set(window, 'delayChat', true)
  })
  await panel.getByText('Retry').click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'mountChat'))).toBe(true)
  const channel = page.getByLabel('Channel or Twitch link')
  await channel.fill('bobross')
  await channel.press('Enter')
  await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'mountChat')())
  await expect(draft).toHaveValue('')
  expect(await page.evaluate(() => Reflect.get(window, 'testSends'))).toBeUndefined()
})

test('a failed guest connection can be restarted without reloading the player', async ({ page }) => {
  await serve(page)
  let attempts = 0
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, ws => {
    attempts++
    ws.onMessage(message => {
      if (String(message).startsWith('NICK')) ws.send(':tmi.twitch.tv 001 guest :ready\r\n')
      if (String(message).startsWith('JOIN')) ws.send(attempts === 1 ? ':tmi.twitch.tv NOTICE * :Offline\r\n'
        : '@room-id=1 :tmi.twitch.tv ROOMSTATE #twitchdev\r\n@id=hello :viewer!v@v PRIVMSG #twitchdev :Connected\r\n')
    })
  })
  await page.goto('/#/live/twitchdev')
  const player = await page.locator('.player video').elementHandle()
  await expect(page.getByText(/Guest chat unavailable/)).toBeVisible()
  expect(attempts).toBe(1)
  await page.getByRole('button', { name: 'Retry chat' }).click({ timeout: 1200 })
  await expect(page.getByRole('log')).toContainText('Connected')
  expect(attempts).toBe(2)
  expect(await player?.evaluate(v => v.isConnected)).toBe(true)
})
