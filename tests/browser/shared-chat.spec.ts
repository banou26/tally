import { expect, test, type Page } from '@playwright/test'
import { button, writes } from './chat-fixture'
import { serve } from './fixture'

const room = async (page: Page) => {
  await serve(page)
  await page.addInitScript(() => {
    const message = (id: string, login: string, user: string, text: string, source: string | null) => ({
      id, sender: { id: user, login }, content: { text }, sourceChannel: source ? { id: source } : null,
    })
    const recentChatMessages = [
      message('foreign', 'willow', '11', 'Other room', '2'),
      message('local', 'fern', '12', 'Our room', '1'),
      message('early', 'cedar', '13', 'Snapshot', '2'),
      message('late', 'birch', '14', 'Check this', null),
    ]
    Object.assign(window, {
      fixtureReturning: true, fixtureFollows: { lake: 'off' }, channelPage: true, catalogPage: true,
      accountOptions: { chat: { mod: true, handle: (name: string) => {
        if (name !== 'TallyChat') return
        return {
          currentUser: { id: '42', login: 'viewer', bitsBalance: 100 },
          user: { id: '1', login: 'lake', self: { isModerator: true }, chatSettings: { rules: [] },
            channel: { id: '1', recentChatMessages } },
        }
      } } },
    })
  })
  await page.route('https://gql.twitch.tv/gql', route => {
    if (!route.request().postData()?.includes('TallyRoomEvents')) return route.fallback()
    const node = { id: 'pin', type: 'MOD', startsAt: new Date().toISOString(), endsAt: null,
      pinnedMessage: { id: 'remote-pin', deletedAt: null, sourceChannel: { id: '2' },
        sender: { id: '15', login: 'pine' }, content: { text: 'Visiting pin' } } }
    const channel = { id: '1', pinnedChatMessages: { edges: [{ node }] } }
    return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: {
      data: { user: { id: '1', login: 'lake', channel } },
    } })
  })
  let push!: (line: string) => void
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, socket => {
    push = line => socket.send(line + '\r\n')
    socket.onMessage(command => {
      if (String(command).startsWith('NICK')) push(':tmi.twitch.tv 001 guest :ready')
      if (String(command).startsWith('JOIN')) {
        push('@room-id=1 :tmi.twitch.tv ROOMSTATE #lake')
        push('@id=early;room-id=1;user-id=13;bits=10 :cedar!c PRIVMSG #lake :Cheer10 live')
      }
    })
  })
  await page.goto('/lake')
  const log = page.getByRole('log')
  await expect(log).toContainText('Cheer10 live')
  await button(page, 'Sign in to chat').click()
  await expect(log).toContainText('Our room')
  await button(page, 'Mod View').click()
  return { log, push }
}

test('history, live overlaps, pins and Activity apply the same shared-room filter and moderation limits', async ({ page }) => {
  const { log, push } = await room(page)
  await expect(log.getByRole('img', { name: 'Shared chat' })).toHaveCount(2)
  await expect(log).not.toContainText('Snapshot')
  await expect(button(page, 'Delete message from @fern')).toHaveCount(1)
  for (const name of ['willow', 'cedar']) {
    await expect(button(page, 'Moderate @' + name)).toHaveCount(0)
    await expect(button(page, 'Delete message from @' + name)).toHaveCount(0)
  }
  const pin = button(page, 'Pinned message')
  await expect(pin).toContainText('Visiting pin')
  await pin.click()
  await expect(button(page, 'Unpin')).toHaveCount(0)
  const feed = page.getByRole('region', { name: 'Activity feed' })
  push('@id=near;room-id=1;user-id=16;bits=5 :oak!o PRIVMSG #lake :Cheer5 here')
  await expect(feed).toContainText('cedar cheered 10 Bits')
  await expect(feed).toContainText('oak cheered 5 Bits')
  await button(page, 'Chat settings').click()
  await page.getByLabel('Hide messages from other channels').check()
  await button(page, 'Done').click()
  await expect(log).not.toContainText('Other room')
  await expect(log).not.toContainText('Cheer10 live')
  await expect(log).toContainText('Our room')
  await expect(pin).toHaveCount(0)
  await expect(feed).not.toContainText('cedar')
  await expect(feed).toContainText('oak cheered 5 Bits')
  await log.getByRole('button', { name: 'oak', exact: true }).click()
  await button(page, 'Mute here').click()
  await expect(feed).not.toContainText('oak')
  push('@target-user-id=16 :tmi.twitch.tv CLEARCHAT #lake :oak')
  push('@id=marker;user-id=17;bits=2 :fir!f PRIVMSG #lake :Cheer2')
  await expect(feed).toContainText('fir cheered 2 Bits')
  await expect(feed).not.toContainText('oak')
  expect(await writes(page)).toEqual([])
})

test('a late shared-room tag cancels moderation without restoring a removed message', async ({ page }) => {
  const { log, push } = await room(page)
  await log.locator('> div').filter({ hasText: 'Check this' }).hover()
  await button(page, 'Moderate @birch').click()
  const dialog = page.getByRole('dialog', { name: 'Moderation' })
  await dialog.getByRole('button', { name: 'Review' }).click()
  await expect(dialog).toContainText('Time out @birch?')
  push('@id=late;room-id=1;source-room-id=2;user-id=14 :birch!b PRIVMSG #lake :Live copy')
  await expect(dialog).toContainText('Moderation unavailable.')
  await page.keyboard.press('Escape')
  await expect(log).not.toContainText('Check this')
  await expect(log.getByText('Live copy', { exact: true })).toHaveCount(1)
  await expect(button(page, 'Delete message from @birch')).toHaveCount(0)
  push('@target-user-id=12 :tmi.twitch.tv CLEARCHAT #lake :fern')
  push('@id=local;room-id=1;source-room-id=2;user-id=12 :fern!f PRIVMSG #lake :Do not restore')
  push('@id=marker;user-id=22 :iris!i PRIVMSG #lake :After clear')
  await expect(log).toContainText('After clear')
  await expect(log).not.toContainText('Do not restore')
  expect(await writes(page)).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'framePaths').filter((path: string) => /\/chat(\/|$)/.test(path)))).toEqual([])
})
