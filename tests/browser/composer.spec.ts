import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serve } from './fixture'

const connect = async (page: Page, mode = 'plain') => {
  await serve(page)
  await page.route(/\/assets\/platform-[\w-]+\.js$/, route => route.fulfill({
    path: 'tests/browser/chat-editor.mjs', contentType: 'text/javascript',
  }))
  await page.route('https://tally.test/assets/twitch-frames.mjs', route => route.fulfill({
    path: 'tests/browser/twitch-frames.mjs', contentType: 'text/javascript',
  }))
  await page.addInitScript(editor => {
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'channelPage', true)
    Reflect.set(window, 'editorMode', editor)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {
      Reflect.set(window, 'wroteClipboard', true)
    } } })
  }, mode)
  await page.goto('/#/live/twitchdev')
  await page.getByText('Sign in to chat', { exact: true }).click()
  await expect(page.getByRole('button', { name: 'Chat identity' })).toBeVisible()
  const field = page.getByLabel('Message', { exact: true })
  await field.fill('A field of sunflowers 🌻')
  return field
}
const post = (page: Page) => page.getByRole('button', { name: 'Chat', exact: true })
const chat = (page: Page) => page.frameLocator('iframe[title="Twitch chat"]')
const back = (page: Page) => page.getByRole('button', { name: 'Back to chat', exact: true }).click()
const sends = (page: Page) => page.evaluate(() => Reflect.get(window, 'testSends') ?? 0)

test('the channel badge carousel opens identity without sending the current draft', async ({ page }) => {
  const field = await connect(page, 'rich')
  await page.getByRole('button', { name: 'Chat identity' }).click()
  await expect(chat(page).getByText('Global badge')).toBeVisible({ timeout: 1700 })
  await back(page)
  await expect(field).toHaveValue('A field of sunflowers 🌻')
  expect(await sends(page)).toBe(0)
})

for (const mode of ['plain', 'rich', 'placeholder']) {
  test('Chat uses the visible ' + mode + ' editor once, then returns to the same player and feed', async ({ page }) => {
    const draft = await connect(page, mode)
    const player = await page.locator('.player video').elementHandle()
    const log = await page.getByRole('log').elementHandle()
    await expect(page.getByText('Stream Chat', { exact: true })).toBeVisible()
    await expect(page.getByText(/Copy & open|Open chat/)).toHaveCount(0)
    await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
    if (mode === 'rich') await draft.press('Enter')
    else await post(page).click({ timeout: 1500 })
    await expect.poll(() => sends(page), { timeout: 3500 }).toBe(1)
    await expect(draft).toHaveValue('')
    await expect(draft).toBeFocused()
    await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
    expect(await page.evaluate(() => Reflect.get(window, 'testDraft'))).toBe('A field of sunflowers 🌻')
    expect(await page.evaluate(() => Reflect.get(window, 'wroteClipboard'))).toBeUndefined()
    expect(await player?.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
    expect(await log?.evaluate(node => node.isConnected)).toBe(true)
  })
}

test('waits for the editor before acting and preserves the draft on rejection', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'holdAccount', true))
  const draft = await connect(page, 'rejected')
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'resumeAccount'))).toBe(true)
  await page.evaluate(() => Reflect.set(window, 'delayChat', true))
  await post(page).click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'mountChat'))).toBe(true)
  await expect(page.getByText('Opening chat…')).toBeVisible({ timeout: 1200 })
  // Resolve the unrelated, read-only balance lookup while the real editor is still loading.
  await page.evaluate(() => {
    Reflect.set(window, 'holdAccount', false)
    Reflect.get(window, 'resumeAccount')()
  })
  await expect(page.getByTitle('Bits balance')).toHaveCount(1)
  expect(await sends(page)).toBe(0)
  await page.evaluate(() => Reflect.get(window, 'mountChat')())
  await expect(chat(page).getByText('Message rejected')).toBeVisible()
  await expect(page.getByText('Check your message', { exact: true })).toBeVisible()
  expect(await sends(page)).toBe(1)
  await back(page)
  await expect(draft).toHaveValue('A field of sunflowers 🌻')
})

for (const mode of ['reused-alert', 'late-rejection']) {
  test('preserves a cleared message when an empty alert fills in place (' + mode + ')', async ({ page }) => {
    const field = await connect(page, mode)
    await post(page).click()
    await expect(page.getByText('Check your message', { exact: true })).toBeVisible({ timeout: 3000 })
    await expect(chat(page).getByRole('alert')).toHaveText('Message rejected')
    await expect(chat(page).getByLabel('Chat on Twitch')).toHaveText('')
    expect(await page.evaluate(() => Reflect.has(window, 'readAlert'))).toBe(false)
    await back(page)
    await expect(field).toHaveValue('A field of sunflowers 🌻')
    expect(await sends(page)).toBe(1)
  })
}

for (const mode of ['denied', 'existing', 'changed', 'ambiguous', 'locked', 'hidden', 'redirect', 'signed-out', 'logout', 'identity-changed']) {
  test('no automatic submission when the chat state is ' + mode, async ({ page }) => {
    const input = await connect(page, mode)
    await post(page).click()
    await expect(page.getByText('Draft saved', { exact: true })).toBeVisible()
    const frame = chat(page)
    await expect(frame.getByLabel('Chat on Twitch')).toBeVisible()
    if (mode === 'existing') {
      await expect(frame.getByLabel('Chat on Twitch')).toHaveText('Another draft')
      expect(await page.evaluate(() => Reflect.has(window, 'readExistingDraft'))).toBe(false)
    }
    if (['denied', 'signed-out', 'identity-changed', 'existing'].includes(mode)) {
      expect(await page.evaluate(() => Reflect.get(window, 'testFills') ?? 0)).toBe(0)
    }
    expect(await sends(page)).toBe(0)
    expect(await page.evaluate(() => Reflect.get(window, 'wroteClipboard'))).toBeUndefined()
    await back(page)
    await expect(input).toHaveValue('A field of sunflowers 🌻')
  })
}

for (const mode of ['uncertain', 'lost']) {
  test((mode === 'uncertain' ? 'an ' : 'a ') + mode + ' response never triggers a second click', async ({ page }) => {
    const field = await connect(page, mode)
    await post(page).click()
    await expect(page.getByText('Check your message', { exact: true })).toBeVisible()
    expect(await sends(page)).toBe(1)
    await back(page)
    await expect(field).toHaveValue('A field of sunflowers 🌻')
    expect(await sends(page)).toBe(1)
  })
}

test('no accidental submission on a failed attachment, retry or channel change', async ({ page }) => {
  const draft = await connect(page)
  await page.evaluate(() => Reflect.set(window, 'fixtureDenied', true))
  await post(page).click()
  const panel = page.getByRole('complementary', { name: 'Stream chat' })
  await expect(panel.getByText(/Couldn’t open chat/)).toBeVisible()
  await back(page)
  await expect(draft).toHaveValue('A field of sunflowers 🌻')
  await post(page).click()
  await expect(panel.getByText(/Couldn’t open chat/)).toBeVisible()
  await page.evaluate(() => Reflect.set(window, 'fixtureDenied', false))
  await panel.getByText('Retry').click()
  await expect(chat(page).getByLabel('Chat on Twitch')).toBeVisible()
  await expect(page.getByText('Draft saved', { exact: true })).toBeVisible()
  expect(await sends(page)).toBe(0)
  await back(page)
  await page.evaluate(() => Reflect.set(window, 'delayChat', true))
  await post(page).click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'mountChat'))).toBe(true)
  const channel = page.getByLabel('Channel or Twitch link')
  await channel.fill('bobross')
  await channel.press('Enter')
  await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'mountChat')())
  await expect(draft).toHaveValue('')
  expect(await sends(page)).toBe(0)
})

test('returning to the draft cancels an outstanding permission request for a message', async ({ page }) => {
  const field = await connect(page, 'pending')
  await post(page).click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  await back(page)
  await field.fill('A different draft')
  await page.evaluate(() => Reflect.get(window, 'finishGrant')())
  await expect(field).toHaveValue('A different draft')
  await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
  expect(await sends(page)).toBe(0)
})

test('only explicit, nonempty messages up to 500 code points open an editor', async ({ page }) => {
  const field = await connect(page)
  for (const text of ['', '   ', '🌻'.repeat(501)]) {
    await field.fill(text)
    await expect(post(page)).toBeDisabled()
    await field.press('Enter')
    await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
  }
  await field.fill('🌻'.repeat(500))
  await expect(post(page)).toBeEnabled()
  await field.fill('/help')
  await post(page).click()
  await expect(page.getByText('Draft saved', { exact: true })).toBeVisible()
  expect(await sends(page)).toBe(0)
  expect(await page.evaluate(() => Reflect.get(window, 'testFills') ?? 0)).toBe(0)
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
