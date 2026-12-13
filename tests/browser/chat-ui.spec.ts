import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { serve } from './fixture'

const enter = async (page: Page, setup?: () => Promise<void>) => {
  await serve(page, 'dist')
  await setup?.()
  await page.addInitScript(() => {
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'channelPage', true)
  })
  let push: (line: string) => void
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, socket => {
    push = line => socket.send(line + '\r\n')
    socket.onMessage(command => {
      if (String(command).startsWith('NICK')) push(':tmi.twitch.tv 001 guest :ready')
      if (String(command).startsWith('JOIN')) push('@room-id=1 :tmi.twitch.tv ROOMSTATE #twitchdev')
    })
  })
  await page.goto('/#/live/twitchdev')
  await expect(page.getByText('Sign in to chat', { exact: true })).toBeVisible()
  return (line: string) => push(line)
}

test('roles, reply context and optional timestamps follow the visible messages', async ({ page }) => {
  const push = await enter(page)
  const log = page.getByRole('log')
  push('@id=first;display-name=Sunset;mod=1;tmi-sent-ts=1643904084794 :sunset!s@s PRIVMSG #twitchdev :Hello there')
  push('@id=next;display-name=Lake;badges=bot-badge/1,subscriber/6;badge-info=subscriber/8;reply-parent-msg-id=first;' +
    'reply-parent-msg-body=Never\\simport :lake!l@l PRIVMSG #twitchdev :Welcome')
  await expect(log.getByRole('img', { name: 'Moderator', exact: true })).toBeVisible()
  await expect(log.getByRole('img', { name: 'Chat bot' })).toBeVisible()
  await expect(log.getByRole('img', { name: 'Subscriber (8 months)' })).toBeVisible()
  await expect(log).toContainText('Replying to @Sunset: Hello there')
  await expect(log).not.toContainText('Never import')
  await expect(log.locator('time')).toHaveCount(0)
  await page.getByRole('button', { name: 'Chat settings' }).click()
  await page.getByLabel('Show timestamps').check()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(log.locator('time')).toHaveAttribute('datetime', new Date(1643904084794).toISOString())
  await expect(log.locator('time')).toHaveText(/^\d\d:\d\d$/)
  push('@target-msg-id=first :tmi.twitch.tv CLEARMSG #twitchdev :Hello there')
  await expect(log).toContainText('Removed')
  await expect(log).not.toContainText('Hello there')
  await expect(log).not.toContainText('Replying to')
})

test('channel and global badge art follows the exact version in chat, pins and recent chatters', async ({ page }) => {
  const image = (id: number) => 'https://static-cdn.jtvnw.net/badges/v1/abcdea1' + id + '-1234-4123-8123-abcdefabcdef/2'
  const badge = (setID: string, version: string, title: string, id: number) => ({ setID, version, title, imageURL: image(id) })
  const push = await enter(page, async () => {
    await page.addInitScript(() => Reflect.set(window, 'catalogPage', true))
    await page.route('https://gql.twitch.tv/gql', route => route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: { data: {
        user: { login: 'twitchdev', broadcastBadges: [badge('subscriber', '1', 'Channel star', 1)] },
        badges: [badge('subscriber', '1', 'Default star', 2), badge('premium', '1', 'Global crown', 3),
          badge('moderator', '1', 'Moderator', 4), badge('subscriber', '2', 'Other star', 5)],
      } },
    }))
    await page.route('https://static-cdn.jtvnw.net/badges/v1/**', route => route.request().url() === image(4)
      ? route.fulfill({ status: 404 })
      : route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"/>' }))
  })
  push('@id=a;badges=moderator/1,subscriber/1,premium/1 :rain!r@r PRIVMSG #twitchdev :Badge test')
  const log = page.getByRole('log')
  await expect(log.getByAltText('Channel star')).toHaveAttribute('src', image(1))
  await expect(log.getByAltText('Global crown')).toHaveAttribute('src', image(3))
  await expect(log.locator('span[role=img][aria-label="Moderator"]')).toBeVisible()
  await expect(log.locator('img')).toHaveCount(2)
  await page.getByRole('button', { name: 'Chat settings' }).click()
  await page.getByLabel('Highlight words').fill('badge')
  await page.getByLabel('Pin latest highlight').check()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.locator('.pin').getByAltText('Channel star')).toBeVisible()
  await page.getByRole('button', { name: 'Recent chatters' }).click()
  await expect(page.getByRole('dialog', { name: 'Recent chatters' }).getByAltText('Global crown')).toBeVisible()
})

test('the recent chatters panel counts distinct visible authors and dismisses back to chat', async ({ page }) => {
  const push = await enter(page)
  const open = page.getByRole('button', { name: 'Recent chatters' })
  push('@id=a;display-name=River;badges=vip/1 :river!r@r PRIVMSG #twitchdev :First')
  push('@id=b;display-name=River;badges=vip/1 :river!r@r PRIVMSG #twitchdev :Second')
  push('@id=c;display-name=Pine :pine!p@p PRIVMSG #twitchdev :Third')
  await open.click()
  const panel = page.getByRole('dialog', { name: 'Recent chatters' })
  await expect(panel.getByRole('listitem')).toHaveCount(2)
  await panel.getByRole('searchbox').fill('ivr')
  await expect(panel.getByRole('listitem')).toHaveCount(0)
  await panel.getByRole('searchbox').fill('IV')
  await expect(panel.getByRole('listitem')).toHaveText('River')
  push(':tmi.twitch.tv CLEARCHAT #twitchdev :river')
  await expect(panel.getByRole('listitem')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(open).toBeFocused()
  await expect(page.getByRole('log')).toContainText('Third')
})

test('Chat identity opens the channel’s own Twitch chat and keeps drafts in Tally', async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 700 })
  await enter(page)
  await page.getByLabel('Chat draft').fill('Still editing')
  await page.getByText('Sign in to chat', { exact: true }).click()
  await expect(page.getByRole('button', { name: 'Chat identity' })).toBeVisible()
  const input = page.getByLabel('Message', { exact: true })
  await expect(input).toHaveValue('Still editing')
  const chat = page.getByRole('complementary', { name: 'Stream chat' })
  expect(await chat.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await chat.getByRole('button', { name: 'Chat identity' }).click()
  const native = page.frameLocator('iframe[title="Twitch chat"]')
  await expect(native.getByLabel('Chat on Twitch')).toHaveValue('')
  await expect(native.getByText('Global badge')).toBeVisible()
  await page.getByRole('button', { name: 'Tally', exact: true }).click()
  await expect(input).toHaveValue('Still editing')
  expect(await page.evaluate(() => Reflect.get(window, 'testSends'))).toBeUndefined()
})

test('denying the identity shortcut leaves the visible Twitch editor available', async ({ page }) => {
  await enter(page)
  await page.getByText('Sign in to chat', { exact: true }).click()
  await page.evaluate(() => Reflect.set(window, 'denyIdentity', true))
  await page.getByRole('button', { name: 'Chat identity', exact: true }).click()
  const native = page.frameLocator('iframe[title="Twitch chat"]')
  await expect(native.getByLabel('Chat on Twitch')).toBeVisible()
  await expect(page.getByText('Opening Twitch…')).toHaveCount(0)
  await expect(native.getByText('Global badge')).toHaveCount(0)
  await expect(page.getByText('Couldn’t open Twitch.')).toHaveCount(0)
  await expect(native.getByRole('button', { name: 'Chat Identity', exact: true })).toBeVisible()
})
