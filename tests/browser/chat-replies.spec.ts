import { expect, test } from '@playwright/test'
import { button, open, writes } from './chat-fixture'
import { serve } from './fixture'

for (const mode of ['build', 'dist']) {
  test(mode + ' opens a pasted chat link in Tally and preserves the current player and draft', async ({ page }) => {
    await serve(page, mode)
    await page.addInitScript(() => {
      window.open = ((href: string, target: string, flags: string) => {
        Reflect.set(window, 'openedChat', { href: new URL(href, location.href).href, target, flags })
        return null
      }) as typeof window.open
    })
    await page.goto('/#/live/lake')
    const draft = page.getByLabel('Chat draft', { exact: true })
    await draft.fill('Keep this in the current room')
    const video = await page.locator('.main-video').elementHandle()
    const origin = mode === 'dist' ? 'https://tally.fkn.app' : new URL(page.url()).origin
    const search = page.getByLabel('Channel or Twitch link')
    for (const [link, room] of [
      ['https://www.twitch.tv/popout/River/chat?popout=true', 'river'],
      ['twitch.tv/embed/Wave/chat?parent=example.org', 'wave'],
      ['https://tally.fkn.app/#/chat/rose', 'rose'],
    ] as const) {
      await search.fill(link)
      await search.press('Enter')
      expect(await page.evaluate(() => Reflect.get(window, 'openedChat'))).toMatchObject({
        href: origin + '/#/chat/' + room, target: '_blank', flags: expect.stringContaining('noopener,noreferrer'),
      })
      await expect(draft).toHaveValue('Keep this in the current room')
      expect(await video!.evaluate(element => element.isConnected)).toBe(true)
    }
  })
}

test('Twitch chat links use the Tally popout and never visit the linked chat page', async ({ page }) => {
  const { log, push, draft } = await open(page)
  await draft.fill('Keep this text')
  push('@id=links :iris!i PRIVMSG #lake :https://www.twitch.tv/popout/Lake/chat?popout= ' +
    'https://www.twitch.tv/embed/Lake/chat?parent=other.test https://twitch.tv.example.org/lake/chat')
  const chats = log.getByRole('link', { name: /^https:\/\/www\.twitch\.tv/ })
  await expect(chats).toHaveCount(2)
  for (const link of await chats.all()) {
    await expect(link).toHaveJSProperty('href', 'https://tally.fkn.app/#/chat/lake')
    await expect(link).toHaveAttribute('rel', /noopener noreferrer/)
  }
  await expect(log.getByRole('link', { name: /example\.org/ })).toHaveAttribute('href', 'https://twitch.tv.example.org/lake/chat')
  await expect(draft).toHaveValue('Keep this text')
  expect(await writes(page)).toEqual([])
})

test('chat search narrows a thread, including after the original message is removed', async ({ page }) => {
  const { log, push } = await open(page)
  push('@id=one;reply-parent-msg-id=abc :iris!i PRIVMSG #lake :Topic one')
  push('@id=two;reply-parent-msg-id=abc :lake!l PRIVMSG #lake :Topic two')
  push('@id=three;reply-parent-msg-id=lost;reply-thread-parent-msg-id=abc :cloud!c PRIVMSG #lake :Topic three')
  await log.getByRole('button', { name: /Replying to @River/ }).first().click()
  await button(page, 'Search messages').click()
  const field = page.getByRole('searchbox', { name: 'Search messages' })
  await field.fill('no such post')
  await expect(log.locator('.chat-text')).toHaveCount(0)
  await field.fill('two')
  await expect(log.locator('.chat-text')).toHaveText(['Topic two'])
  await field.press('Escape')
  await expect(log.locator('.chat-text')).toHaveCount(4)
  push('@target-msg-id=abc :tmi.twitch.tv CLEARMSG #lake :Kappa')
  await expect(log.locator('.chat-text')).toHaveText(['Topic one', 'Topic two', 'Topic three'])
  await expect(log).not.toContainText('Kappa')
  await button(page, 'Back to all chat').click()
  await log.getByRole('button', { name: 'View thread', exact: true }).first().click()
  await expect(log.locator('.chat-text')).toHaveText(['Topic one', 'Topic two', 'Topic three'])
  await expect(log).not.toContainText('My message')
})

test('mentions and direct replies stay local, searchable and independent of the draft', async ({ page }) => {
  const { log, push, draft } = await open(page)
  push('@id=mention;user-id=17 :iris!i PRIVMSG #lake :Hello @ViEwEr!')
  push('@id=email :cloud!c PRIVMSG #lake :cloud@viewer.test ||@viewer||')
  push('@id=url :river!r PRIVMSG #lake :https://example.org/@viewer')
  push('@id=same;user-id=42 :viewer!v PRIVMSG #lake :@viewer myself')
  push('@id=direct;reply-parent-msg-id=mine :marsh!m PRIVMSG #lake :Reply without a name')
  push('@id=old;reply-parent-msg-id=gone;reply-parent-user-id=42 :rose!r PRIVMSG #lake :Older reply')
  await expect(log.locator('mark.mention')).toHaveText(['@ViEwEr', '@viewer'])
  await draft.fill('Local draft')
  await button(page, 'Search messages').click()
  const filter = button(page, 'Mentions and replies')
  await filter.click()
  await expect(filter).toHaveAttribute('aria-pressed', 'true')
  await expect(log.locator('.chat-text')).toHaveText(['Hello @ViEwEr!', 'Reply without a name', 'Older reply'])
  const field = page.getByRole('searchbox', { name: 'Search messages' })
  await field.fill('to:me from:rose')
  await expect(log.locator('.chat-text')).toHaveText(['Older reply'])
  await filter.click()
  await expect(field).toHaveValue('from:rose')
  await field.press('Escape')
  await expect(draft).toHaveValue('Local draft')
  await draft.fill('/mentions')
  await draft.press('Enter')
  await expect(field).toHaveValue('to:me')
  push('@target-msg-id=mention :tmi.twitch.tv CLEARMSG #lake :Hello')
  await expect(log.locator('.chat-text')).toHaveText(['Reply without a name', 'Older reply'])
  await button(page, 'Chat settings').click()
  await page.getByLabel('Anonymous chat', { exact: true }).check()
  await expect(filter).toHaveCount(0)
  await expect(log).toContainText('My message')
  await expect(log.locator('mark.mention')).toHaveCount(0)
  expect(await writes(page)).toEqual([])
})

test('opening a reply from search shows the whole thread and Back restores the results', async ({ page }) => {
  const { log, push, draft } = await open(page)
  push('@id=first;reply-parent-msg-id=mine :iris!i PRIVMSG #lake :One new reply')
  push('@id=extra;reply-parent-msg-id=mine :lake!l PRIVMSG #lake :Another reply')
  await draft.fill('Draft in this tab')
  await button(page, 'Search messages').click()
  const search = page.getByRole('searchbox', { name: 'Search messages' })
  await search.fill('from:iris')
  await log.getByRole('button', { name: /Replying to @Viewer/ }).click()
  await expect(log.locator('.chat-text')).toHaveText(['My message', 'One new reply', 'Another reply'])
  await expect(log).not.toContainText('Kappa')
  await button(page, 'Back to search').click()
  await expect(search).toHaveValue('from:iris')
  await expect(log.locator('.chat-text')).toHaveText(['One new reply'])
  await expect(draft).toHaveValue('Draft in this tab')
  expect(await writes(page)).toEqual([])
})

test('Tab completes a localized chatter by login without sending a message', async ({ page }) => {
  const { log, push, draft } = await open(page)
  push('@id=localized;display-name=川;user-id=81 :brook!b PRIVMSG #lake :Another stream')
  await expect(log).toContainText('Another stream')
  await draft.fill('Welcome @bro')
  await draft.press('Tab')
  await expect(draft).toHaveValue('Welcome @brook ')
  expect(await writes(page)).toEqual([])
})

test('/mentions retries a missing identity only on request and never clears the draft on refusal', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Object.assign(window, {
    fixtureReturning: true, channelPage: true, fixtureFollows: { lake: 'off' },
    accountOptions: { chat: { handle: (name: string) => name === 'TallyChat' ? {} : undefined } },
  }))
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, socket => socket.onMessage(line => {
    if (String(line).startsWith('NICK')) socket.send(':tmi.twitch.tv 001 guest :ready\r\n')
    if (String(line).startsWith('JOIN')) socket.send('@room-id=1 :tmi.twitch.tv ROOMSTATE #lake\r\n' +
      '@id=a;user-id=11 :river!r PRIVMSG #lake :Hey @viewer\r\n@id=b;user-id=12 :sky!s PRIVMSG #lake :Hello\r\n')
  }))
  await page.goto('/#/live/lake')
  await button(page, 'Sign in to chat').click()
  const countReads = () => page.evaluate(() => (Reflect.get(window, 'chatOperations') ?? [])
    .filter((item: { name: string }) => item.name === 'TallyChat').length)
  await expect.poll(countReads).toBe(1)
  const draft = page.getByLabel('Message', { exact: true })
  await draft.fill('/mentions')
  await draft.press('Enter')
  await expect(page.locator('.compose-feedback')).toContainText('Try again.')
  await expect(draft).toHaveValue('/mentions')
  await expect(page.getByRole('log').locator('.chat-text')).toHaveCount(2)
  expect(await countReads()).toBe(2)
  await page.evaluate(() => { delete Reflect.get(window, 'accountOptions').chat.handle })
  await draft.press('Enter')
  await expect(page.getByRole('searchbox', { name: 'Search messages' })).toHaveValue('to:me')
  await expect(page.getByRole('log').locator('.chat-text')).toHaveText(['Hey @viewer'])
  expect(await countReads()).toBe(3)
  expect(await writes(page)).toEqual([])
})
