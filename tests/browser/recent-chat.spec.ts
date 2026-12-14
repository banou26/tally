import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const room = async (page: Page, connected = false) => {
  await serve(page, 'dist')
  await page.route('https://static-cdn.jtvnw.net/badges/v1/**', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"/>',
  }))
  await page.addInitScript(connected => {
    if (connected) sessionStorage.setItem('tally.reconnect', '1')
    Object.assign(window, {
      fixtureReturning: true, channelPage: true, fixtureFollows: { lake: 'off' },
      accountOptions: { recent: true },
    })
  }, connected)
  let push: (line: string) => void
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, ws => {
    push = line => ws.send(line + '\r\n')
    ws.onMessage(msg => {
      if (String(msg).startsWith('NICK')) push(':tmi.twitch.tv 001 guest :ready')
      if (String(msg).startsWith('JOIN')) {
        push('@room-id=1 :tmi.twitch.tv ROOMSTATE #lake')
        push('@id=now;user-id=17 :wave!w PRIVMSG #lake :Last wave')
      }
    })
  })
  await page.goto('/#/live/lake')
  const log = page.getByRole('log')
  await expect(log).toContainText('Last wave')
  return { log, push: (line: string) => push(line) }
}

test('connected chat merges earlier Twitch rows with live chat once and drops them on disconnect', async ({ page }) => {
  const { log, push } = await room(page, true)
  await expect(log).toContainText('Before joining')
  await expect(log.locator('.chat-text')).toHaveText(['Before joining', 'Earlier chatter', 'Last wave'])
  const riverRow = log.locator('> div').nth(0)
  await expect(riverRow.getByRole('button', { name: 'River', exact: true })).toBeVisible()
  await expect(riverRow.locator('bdi')).toHaveCSS('color', 'rgb(255, 106, 51)')
  await expect(riverRow.locator('img.chat-badge')).toHaveCount(2)
  await expect(riverRow.getByAltText('Prime Gaming')).toHaveAttribute('src', 'https://static-cdn.jtvnw.net/badges/v1/bbbe0db0-a598-423e-86d0-f9fb98ca1933/2')
  await expect(riverRow.getByAltText('6-Month Subscriber')).toHaveAttribute('src', 'https://static-cdn.jtvnw.net/badges/v1/sub-6-month/2')
  const cloudRow = log.locator('> div').nth(1)
  await expect(cloudRow.getByRole('button', { name: 'CloudNine', exact: true })).toBeVisible()
  await expect(cloudRow.locator('bdi')).toHaveCSS('color', 'rgb(102, 176, 102)')
  await expect(cloudRow.locator('.chat-badge')).toHaveCount(0)
  push('@login=river;target-msg-id=abc :tmi.twitch.tv CLEARMSG #lake :Before joining')
  await expect(log).not.toContainText('Before joining')
  await expect(log).toContainText('Earlier chatter')
  await page.getByRole('button', { name: 'Recent chatters' }).click()
  const chatters = page.getByRole('dialog', { name: 'Recent chatters' })
  await expect(chatters.getByRole('button', { name: 'CloudNine', exact: true })).toBeVisible()
  await expect(chatters.locator('bdi').first()).toHaveCSS('color', 'rgb(102, 176, 102)')
  await page.getByRole('button', { name: 'User menu' }).click()
  await page.getByRole('button', { name: 'Log Out', exact: true }).click()
  await expect(log.locator('.chat-text')).toHaveText(['Last wave'])
})

test('guest history is opt-in, channel-scoped, ordered, deduplicated and respects moderation during the request', async ({ page }) => {
  let calls = 0
  page.on('request', req => { if (new URL(req.url()).hostname === 'recent-messages.robotty.de') calls++ })
  const { log, push } = await room(page)
  const ready = Promise.withResolvers<void>()
  let reads = 0
  await page.route('https://recent-messages.robotty.de/**', async r => {
    const url = new URL(r.request().url())
    expect(url.pathname).toBe('/api/v2/recent-messages/lake')
    expect(url.searchParams.get('hide_moderated_messages')).toBe('true')
    expect(r.request().headers().referer).toBeUndefined()
    expect(r.request().headers().cookie).toBeUndefined()
    reads++
    await ready.promise
    await r.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { messages: [
      '@id=old;user-id=4;emotes=25:0-4 :river!r PRIVMSG #lake :Kappa hi',
      '@id=other :river!r PRIVMSG #ocean :wrong channel',
      '@id=cleared;user-id=6 :cloud!c PRIVMSG #lake :cleared',
      '@id=deleted :rain!r PRIVMSG #lake :deleted',
      '@id=mod;rm-deleted=1 :rain!r PRIVMSG #lake :moderated',
      '@id=now :wave!w PRIVMSG #lake :Last wave',
    ] } })
  })
  await page.getByRole('button', { name: 'Chat settings' }).click()
  expect(calls).toBe(0)
  await page.getByLabel('Load earlier guest messages').check()
  await expect.poll(() => reads).toBe(1)
  push('@target-msg-id=deleted :tmi.twitch.tv CLEARMSG #lake :deleted')
  push('@target-user-id=6 :tmi.twitch.tv CLEARCHAT #lake :cloud')
  push('@id=next :wave!w PRIVMSG #lake :Live now')
  await expect(log).toContainText('Live now')
  ready.resolve()
  await expect(log.locator('.chat-text')).toHaveText([' hi', 'Last wave', 'Live now'])
  await expect(log.getByRole('img', { name: 'Kappa' })).toBeVisible()
  push('@id=old :river!r PRIVMSG #lake :Kappa hi')
  push('@target-msg-id=old :tmi.twitch.tv CLEARMSG #lake :Kappa hi')
  await expect(log.getByText('Removed')).toHaveCount(1)
  await page.getByLabel('Load earlier guest messages').uncheck()
  await expect(log.locator('.chat-text')).toHaveText(['Last wave', 'Live now'])
  expect(calls).toBe(1)
})

test('turning off guest history discards a late response without interrupting live messages', async ({ page }) => {
  const { log, push } = await room(page)
  const ready = Promise.withResolvers<void>()
  const requested = Promise.withResolvers<void>()
  await page.route('https://recent-messages.robotty.de/**', async r => {
    requested.resolve()
    await ready.promise
    await r.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: {
      messages: ['@id=late :cloud!c PRIVMSG #lake :No longer wanted'],
    } })
  })
  await page.getByRole('button', { name: 'Chat settings' }).click()
  const enable = page.getByLabel('Load earlier guest messages')
  await enable.check()
  await requested.promise
  const aborted = page.waitForEvent('requestfailed', req => req.url().startsWith('https://recent-messages.robotty.de/'))
  await enable.uncheck()
  await aborted
  ready.resolve()
  push('@id=next :wave!w PRIVMSG #lake :Still connected')
  await expect(log.locator('.chat-text')).toHaveText(['Last wave', 'Still connected'])
})
