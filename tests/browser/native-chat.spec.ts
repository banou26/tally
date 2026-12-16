import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

test('joining and using chat never visits a Twitch chat page, including in the background', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => {
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'channelPage', true)
  })
  await page.goto('/#/live/twitchdev')
  await page.getByText('Sign in to chat', { exact: true }).click()
  const chat = page.getByRole('complementary', { name: 'Stream chat' })
  await expect(chat.getByTitle('Bits balance')).toBeVisible()
  const visits = () => page.evaluate(() => (Reflect.get(window, 'framePaths') as string[])
    .filter(path => /\/chat(\/|$)/.test(path)))
  expect.soft(await visits()).toEqual([])
  await chat.getByRole('button', { name: 'Chat identity' }).click()
  await expect(chat.getByRole('dialog', { name: 'Chat identity' })).toBeVisible({ timeout: 2500 })
  await chat.getByRole('button', { name: 'Close', exact: true }).click()
  await chat.getByLabel('Message', { exact: true }).fill('New message')
  await chat.getByRole('button', { name: 'Chat', exact: true }).click()
  await expect(chat.getByLabel('Message', { exact: true })).toHaveValue('')
  await expect(chat.getByRole('log')).toBeVisible()
  await expect(chat.locator('iframe')).toHaveCount(0)
  await expect(chat.getByRole('button', { name: 'Open chat editor' })).toHaveCount(0)
  expect(await visits()).toEqual([])
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const writes = (page: Page) => page.evaluate(() => Reflect.get(window, 'chatOperations')
  .filter((item: { write: boolean }) => item.write))
const open = async (page: Page, options: { mod?: boolean, cheer?: boolean, slow?: number } = {}) => {
  await serve(page, 'dist')
  await page.addInitScript(options => {
    Object.assign(window, {
      fixtureReturning: true, fixtureFollows: { lake: 'off' }, channelPage: true, accountOptions: { chat: options },
    })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => Reflect.set(window, 'copied', text) } })
  }, options)
  let push: (line: string) => void
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, socket => {
    push = line => socket.send(line + '\r\n')
    socket.onMessage(command => {
      if (String(command).startsWith('NICK')) push(':tmi.twitch.tv 001 guest :ready')
      if (String(command).startsWith('JOIN')) push('@room-id=1;slow=' + (options.slow ?? 0) + ' :tmi.twitch.tv ROOMSTATE #lake')
    })
  })
  await page.goto('/#/live/lake')
  await button(page, 'Sign in to chat').click()
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  const log = page.getByRole('log')
  const draft = page.getByLabel('Message', { exact: true })
  push!('@id=abc;user-id=11;display-name=River;emotes=25:0-4 :river!r PRIVMSG #lake :Kappa ||secret||')
  push!('@id=mine;user-id=42;display-name=Viewer :viewer!v PRIVMSG #lake :My message')
  await expect(log.locator('.chat-text')).toHaveCount(2)
  return { draft, log, push: (line: string) => push(line) }
}

test('a reply targets the visible message ID, never the quoted text, and can be canceled', async ({ page }) => {
  const { log, draft, push } = await open(page)
  await draft.fill('Draft preserved')
  await log.locator('> div').first().hover()
  await button(page, 'Reply to @river').click()
  await expect(draft).toBeFocused()
  await expect(page.locator('.reply-to')).toContainText('Kappa [spoiler]')
  await expect(draft).toHaveValue('Draft preserved')
  await draft.press('Escape')
  await expect(page.locator('.reply-to')).toHaveCount(0)
  await log.locator('> div').first().hover()
  await button(page, 'Reply to @river').click()
  await draft.press('Enter')
  await expect(draft).toHaveValue('')
  expect(await writes(page)).toMatchObject([{ name: 'TallySendMessage', variables: {
    input: { message: 'Draft preserved', replyParentMessageID: 'abc' },
  } }])
  await log.locator('> div').first().hover()
  await button(page, 'Reply to @river').click()
  await draft.fill('Second message')
  push('@target-msg-id=abc :tmi.twitch.tv CLEARMSG #lake :Kappa')
  await expect(page.locator('.reply-to')).toContainText('Original message unavailable.')
  await draft.press('Enter')
  await expect(draft).toHaveValue('Second message')
  expect(await writes(page)).toHaveLength(1)
  await button(page, 'Cancel reply').click()
  await expect(button(page, 'Chat')).toBeEnabled()
})

test('the keyboard reaches each message action and copied text respects spoiler visibility', async ({ page }) => {
  const { log } = await open(page)
  await log.focus()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Reply to @viewer')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(button(page, 'Reply to @river')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(button(page, 'Copy message from @river')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'copied'))).toBe('Kappa [spoiler]')
  await page.keyboard.press('Escape')
  await expect(log).toBeFocused()
  await button(page, 'Reveal spoiler').click()
  await log.locator('> div').first().hover()
  await log.locator('.message-buttons').first().locator('button').last().click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'copied'))).toBe('Kappa secret')
  await expect(page.getByRole('separator', { name: 'Read up to here' })).toHaveCount(0)
  expect(await writes(page)).toEqual([])
})

test('only the viewer’s own row can be deleted without a moderation role', async ({ page }) => {
  const { draft, log } = await open(page)
  await draft.fill('Unsent')
  await expect(button(page, 'Delete message from @river')).toHaveCount(0)
  await log.locator('> div').last().hover()
  await button(page, 'Delete message from @viewer').click()
  const dialog = page.getByRole('dialog', { name: 'Delete message' })
  await expect(dialog).toContainText('My message')
  await dialog.press('Escape')
  expect(await writes(page)).toEqual([])
  await log.locator('> div').last().hover()
  await button(page, 'Delete message from @viewer').click()
  await dialog.getByRole('button', { name: 'Delete message' }).click()
  await expect(log).not.toContainText('My message')
  await expect(log).toContainText('Removed')
  await expect(draft).toHaveValue('Unsent')
  expect(await writes(page)).toMatchObject([{ name: 'TallyDeleteMessage', variables: { input: { channelID: '1', messageID: 'mine' } } }])
})

test('losing the moderator role at confirmation removes the privileged controls', async ({ page }) => {
  const { log } = await open(page, { mod: true })
  await log.locator('> div').first().hover()
  await button(page, 'Delete message from @river').click()
  await page.evaluate(() => { Reflect.get(window, 'accountOptions').chat.mod = false })
  await button(page, 'Delete message').click()
  await expect(page.getByRole('alert')).toContainText('Action canceled.')
  await page.keyboard.press('Escape')
  await expect(button(page, 'Delete message from @river')).toHaveCount(0, { timeout: 1500 })
  await expect(button(page, 'Mod View')).toHaveCount(0)
  await button(page, 'River').click()
  await expect(button(page, 'Moderate')).toHaveCount(0)
  expect(await writes(page)).toEqual([])
})

test('moderation never acts on a removed row after review', async ({ page }) => {
  const { push } = await open(page, { mod: true })
  await button(page, 'River').click()
  await button(page, 'Moderate').click()
  const dialog = page.getByRole('dialog', { name: 'Moderation' })
  await dialog.getByLabel('Action').selectOption('ban')
  await dialog.getByRole('button', { name: 'Review' }).click()
  await expect(dialog).toContainText('Ban @river?')
  push('@target-msg-id=abc :tmi.twitch.tv CLEARMSG #lake :Kappa')
  await expect(dialog).toContainText('Moderation unavailable.')
  expect(await writes(page)).toEqual([])
})

test('automatic Mod View requires the signed-in room role and keeps the viewer’s layout and draft', async ({ page }) => {
  const { log, draft, push } = await open(page, { mod: true })
  const toolbar = page.getByRole('group', { name: 'Moderator tools' })
  const activity = page.getByRole('region', { name: 'Activity feed' })
  await expect(toolbar).toHaveCount(0)
  await draft.fill('Still writing')
  await button(page, 'Chat settings').click()
  await page.getByLabel('Start in Mod View where I moderate').check({ timeout: 1600 })
  await button(page, 'Done').click()
  await expect(toolbar).toBeVisible()
  await expect(activity).toBeVisible()
  await expect(button(page, 'Mod View')).toHaveAttribute('aria-pressed', 'true')
  push('@id=via;user-id=55;source-room-id=2;room-id=1 :elm!e PRIVMSG #lake :From elsewhere')
  await expect(log).toContainText('From elsewhere')
  await expect(button(page, 'Moderate @elm')).toHaveCount(0)
  await expect(button(page, 'Moderate @viewer')).toHaveCount(0)
  await log.locator('> div').first().hover()
  await button(page, 'Moderate @river').click()
  const dialog = page.getByRole('dialog', { name: 'Moderation' })
  await expect(dialog.getByLabel('Chatter')).toHaveValue('river')
  await button(page, 'Review').click()
  push('@target-msg-id=abc :tmi.twitch.tv CLEARMSG #lake :Kappa')
  await expect(dialog).toContainText('Moderation unavailable.')
  await page.keyboard.press('Escape')
  await expect(activity).toContainText('Message removed')
  await button(page, 'Mod View').click()
  await expect(toolbar).toHaveCount(0)
  await expect(activity).toHaveCount(0)
  await expect(draft).toHaveValue('Still writing')
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tally.prefs')!).chat)).toEqual({ autoModView: true })
  expect(await writes(page)).toEqual([])
})

for (const mod of [false, true]) {
  test('a saved Mod View preference with a ' + (mod ? 'moderator' : 'viewer') + ' role never grants access itself', async ({ page }) => {
    await page.addInitScript(() => {
      if (window === window.top) localStorage.setItem('tally.prefs', JSON.stringify({ chat: { autoModView: true } }))
    })
    const { draft } = await open(page, { mod })
    const toolbar = page.getByRole('group', { name: 'Moderator tools' })
    await expect(toolbar).toHaveCount(mod ? 1 : 0, { timeout: 1800 })
    await expect(button(page, 'Mod View')).toHaveCount(mod ? 1 : 0)
    await draft.fill('/help')
    await draft.press('Enter')
    await expect(page.getByRole('dialog').getByText('/ban', { exact: true })).toHaveCount(mod ? 1 : 0)
    await page.keyboard.press('Escape')
    await button(page, 'Chat settings').click()
    await page.getByLabel('Anonymous chat').check()
    await button(page, 'Done').click()
    await expect(toolbar).toHaveCount(0)
    await expect(button(page, 'Mod View')).toHaveCount(0)
    expect(await writes(page)).toEqual([])
  })
}

test('a moderator confirms one timeout and the viewer’s messages clear', async ({ page }) => {
  const { log } = await open(page, { mod: true })
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => name === 'TallyBan' ? {
      banUserFromChatRoom: { ban: { isPermanent: false, bannedUser: { id: '11', login: 'river' } }, error: null },
    } : undefined
  })
  await button(page, 'River').click()
  await button(page, 'Moderate').click()
  const panel = page.getByRole('dialog', { name: 'Moderation' })
  await panel.getByLabel('Timeout in seconds').fill('30')
  await panel.getByLabel('Reason').fill('Repeated spam')
  await panel.getByRole('button', { name: 'Review' }).click()
  expect(await writes(page)).toEqual([])
  await panel.getByRole('button', { name: 'Confirm time out' }).click()
  await expect(panel).toHaveCount(0)
  await expect(log).toContainText('Removed')
  await expect(log).toContainText('My message')
  expect(await writes(page)).toMatchObject([{ name: 'TallyBan', variables: { input: {
    channelID: '1', userId: '11', bannedUserLogin: 'river', expiresIn: '30s', reason: 'Repeated spam',
  } } }])
})

test('a viewer can mute someone just in this room and restore their earlier messages', async ({ page }) => {
  const { log, push } = await open(page)
  await button(page, 'River').click()
  await button(page, 'Mute here').click()
  await expect(log).not.toContainText('River')
  push('@id=more;user-id=11 :river!r PRIVMSG #lake :While muted')
  await button(page, 'Chat settings').click()
  await button(page, 'Unmute @river').click()
  await button(page, 'Done').click()
  await expect(log).toContainText('River')
  await expect(log).not.toContainText('While muted')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('river')
  expect(await writes(page)).toEqual([])
})

test('an active viewer list stays separate from recent messages and supports mentions', async ({ page }) => {
  const { draft, log } = await open(page)
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => name === 'TallyChatters' ? {
      currentUser: { id: '42' }, channel: { id: '1', chatters: { count: 3, moderators: [{ login: 'oak' }],
        viewers: [{ login: 'oak' }, { login: 'river' }, { login: 'viewer' }] } },
    } : undefined
  })
  await button(page, 'Recent chatters').click()
  await button(page, 'People in chat').click()
  const panel = page.getByRole('dialog', { name: 'People in chat' })
  await expect(panel.getByRole('button', { name: 'oak' })).toHaveCount(1)
  await panel.getByRole('button', { name: 'oak' }).click()
  await button(page, 'Mention').click()
  await expect(draft).toHaveValue('@oak ')
  await expect(log).not.toContainText('oak')
  expect(await writes(page)).toEqual([])
})

test('role commands show only the requested group and never send chat or open Twitch chat', async ({ page }) => {
  const { draft } = await open(page)
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => name === 'TallyChatters' ? {
      currentUser: { id: '42' }, channel: { id: '1', chatters: { count: 4,
        moderators: [{ login: 'oak' }, { login: 'oak' }], vips: [{ login: 'cedar' }], viewers: [{ login: 'maple' }] } },
    } : undefined
  })
  for (const [command, title, chatter] of [['/mods', 'Moderators', 'oak'], ['/VIPS', 'VIPs', 'cedar']] as const) {
    await draft.fill(command)
    await draft.press('Enter')
    const panel = page.getByRole('dialog', { name: title, exact: true })
    await expect(panel.getByRole('listitem')).toHaveText([chatter], { timeout: 1800 })
    await expect(panel).not.toContainText('4 in chat')
    await panel.getByRole('button', { name: chatter }).click()
    await expect(page.getByRole('dialog', { name: 'Viewer card' })).toContainText(chatter)
    await page.keyboard.press('Escape')
    await expect(draft).toBeFocused()
  }
  expect(await writes(page)).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'framePaths').filter((path: string) => path.includes('/chat')))).toEqual([])
})

test('a declined role list shows only recent local badges, honoring changes and removals', async ({ page }) => {
  const { draft, push } = await open(page)
  push('@id=a;badges=moderator/1 :oak!o PRIVMSG #lake :One')
  push('@id=b;badges=vip/1 :cedar!c PRIVMSG #lake :Two')
  push('@id=c;badges=moderator/1;source-room-id=2;room-id=1 :guest!g PRIVMSG #lake :Other room')
  push('@id=d;badges=moderator/1 :pine!p PRIVMSG #lake :Three')
  push('@id=e :pine!p PRIVMSG #lake :Four')
  await draft.fill('/mods')
  await draft.press('Enter')
  const panel = page.getByRole('dialog', { name: 'Moderators' })
  await expect(panel.getByText('Recent moderators')).toBeVisible({ timeout: 1800 })
  await expect(panel.getByRole('listitem')).toHaveText(['oak'])
  push('@target-msg-id=a :tmi.twitch.tv CLEARMSG #lake :One')
  await expect(panel.getByRole('listitem')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await draft.fill('/vips')
  await draft.press('Enter')
  await expect(page.getByRole('dialog', { name: 'VIPs' }).getByRole('listitem')).toHaveText(['cedar'])
  expect(await writes(page)).toEqual([])
})

test('command completion and viewer lookup are local and honor the current role', async ({ page }) => {
  const { draft } = await open(page)
  await draft.fill('/us')
  await draft.press('Tab')
  await expect(draft).toHaveValue('/user ', { timeout: 1200 })
  await draft.press('Escape')
  await expect(draft).toHaveValue('/us')
  await draft.fill('/user @River')
  await draft.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Viewer card' })).toContainText('River')
  await page.keyboard.press('Escape')
  for (const command of ['/user @nobody', '/ban @river', '/mod river', '/timeout river 30', '/mods secret']) {
    await draft.fill(command)
    await draft.press('Enter')
    await expect(draft).toHaveValue(command)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  expect(await writes(page)).toEqual([])
})

test('a moderator shortcut requires review, confirmation and a fresh role check', async ({ page }) => {
  const { draft } = await open(page, { mod: true })
  await draft.fill('/timeout @River 2m Repeated spam')
  await draft.press('Enter')
  const panel = page.getByRole('dialog', { name: 'Moderation' })
  await expect(panel.getByLabel('Timeout in seconds')).toHaveValue('120', { timeout: 1500 })
  await expect(panel.getByLabel('Chatter')).toHaveValue('river')
  await expect(panel.getByLabel('Reason')).toHaveValue('Repeated spam')
  await button(page, 'Review').click()
  await expect(panel).toContainText('Time out @river?')
  expect(await writes(page)).toEqual([])
  await page.evaluate(() => { Reflect.get(window, 'accountOptions').chat.mod = false })
  await button(page, 'Confirm time out').click()
  await expect(panel.getByRole('alert')).toBeVisible()
  expect(await writes(page)).toEqual([])
})

test('returning to the composer abandons the old moderation review before another command', async ({ page }) => {
  const { draft } = await open(page, { mod: true })
  await draft.fill('/ban river reason')
  await draft.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Moderation' })
  await button(page, 'Review').click()
  await expect(dialog).toContainText('Ban @river?')
  await draft.focus()
  await expect(dialog).toHaveCount(0, { timeout: 1200 })
  await draft.fill('/warn river No spoilers')
  await draft.press('Enter')
  await expect(dialog.getByLabel('Action')).toHaveValue('warn')
  await expect(dialog.getByLabel('Reason')).toHaveValue('No spoilers')
  await button(page, 'Review').click()
  await expect(dialog).toContainText('Warn @river?')
  expect(await writes(page)).toEqual([])
})

test('command suggestions complete without executing and can be dismissed in theater mode', async ({ page }) => {
  const { draft } = await open(page, { mod: true })
  await button(page, 'Chat settings').click()
  await page.getByRole('dialog', { name: 'Chat settings' }).getByLabel('Theater mode').check()
  await button(page, 'Done').click()
  await draft.fill('/slo')
  const menu = page.getByRole('listbox', { name: 'Chat commands' })
  await expect(menu.getByRole('option')).toHaveCount(2, { timeout: 1000 })
  await draft.press('ArrowDown')
  await expect(menu.getByRole('option', { selected: true })).toContainText('/slow')
  await draft.press('Enter')
  await expect(draft).toHaveValue('/slow ')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await draft.pressSequentially('37')
  await draft.press('Enter')
  const panel = page.getByRole('dialog', { name: 'Moderation' })
  await expect(panel.getByLabel('Setting')).toHaveValue('37')
  await page.keyboard.press('Escape')
  await draft.fill('/')
  await draft.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(draft).toHaveValue('/')
  await expect(page.locator('.watch.theater')).toBeVisible()
  expect(await writes(page)).toEqual([])
})

test.describe('phone command picker', () => {
  test.use({ viewport: { width: 360, height: 720 }, hasTouch: true })
  for (const [width, height] of [[320, 580], [740, 390]] as const) {
    test('the sticky player leaves commands and Close tappable at ' + width + 'px', async ({ page }) => {
      await page.setViewportSize({ width, height })
      const { draft } = await open(page, { mod: true })
      const exposed = (node: Element) => {
        const { x, y, width, height } = node.getBoundingClientRect()
        return node.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }
      await draft.tap()
      await draft.fill('/tim')
      const option = page.getByRole('option', { name: /\/timeout/ })
      expect(await option.evaluate(exposed)).toBe(true)
      await option.tap()
      await draft.pressSequentially('river 30')
      await draft.press('Enter')
      const dialog = page.getByRole('dialog', { name: 'Moderation' })
      const close = dialog.getByRole('button', { name: 'Close', exact: true })
      expect(await close.evaluate(exposed)).toBe(true)
      await close.tap()
      await expect(dialog).toHaveCount(0)
      expect(await writes(page)).toEqual([])
    })
  }
  test('touch inserts a viewer command and keeps the keyboard target in Tally', async ({ page }) => {
    const { draft } = await open(page)
    await draft.fill('/')
    const menu = page.getByRole('listbox', { name: 'Chat commands' })
    await expect(menu).toBeVisible({ timeout: 1200 })
    await expect(menu.getByText('/ban', { exact: true })).toHaveCount(0)
    expect(await menu.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().top >= 0)).toBe(true)
    await menu.getByText('/mods', { exact: true }).tap()
    await expect(draft).toHaveValue('/mods ')
    await expect(draft).toBeFocused()
    await expect(menu).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await writes(page)).toEqual([])
  })
})

test('the picker includes unseen account emotes without sending a message', async ({ page }) => {
  const { draft, push } = await open(page)
  push('@target-msg-id=abc :tmi.twitch.tv CLEARMSG #lake :Kappa')
  await expect(page.getByRole('log').getByAltText('Kappa')).toHaveCount(0)
  await button(page, 'Choose emote').click()
  await page.getByLabel('Search emotes').fill('kap')
  await button(page, 'Kappa').click()
  await expect(draft).toHaveValue('Kappa ')
  await draft.fill(':ka')
  await draft.press('Tab')
  await expect(draft).toHaveValue('Kappa ')
  expect(await writes(page)).toEqual([])
})

test('slow mode starts only after confirmation and holds the draft until the interval ends', async ({ page }) => {
  const { draft } = await open(page, { slow: 2 })
  await draft.fill('First')
  await draft.press('Enter')
  await expect(draft).toHaveValue('')
  await draft.fill('Second')
  await expect(page.locator('.compose button.primary')).toBeDisabled()
  await draft.press('Enter')
  expect(await writes(page)).toHaveLength(1)
  await expect(button(page, 'Chat')).toBeEnabled()
  await expect(draft).toHaveValue('Second')
})

test('cheering requires reviewing a separate message and amount', async ({ page }) => {
  const { draft } = await open(page, { cheer: true })
  await draft.fill('Untouched')
  await button(page, 'Cheer').click()
  const panel = page.getByRole('dialog', { name: 'Cheer' })
  await panel.getByRole('spinbutton').fill('600')
  await panel.getByLabel('Cheer message').fill('Well done')
  await panel.getByLabel('Cheer message').press('Enter')
  await panel.getByRole('button', { name: 'Review cheer' }).click()
  await expect(panel).toContainText('Cheer 600 Bits on @lake?')
  expect(await writes(page)).toEqual([])
  await panel.getByRole('button', { name: 'Cheer 600 Bits' }).click()
  await expect(panel).toHaveCount(0)
  await expect(draft).toHaveValue('Untouched')
  await expect(page.getByTitle('Bits balance')).toHaveText('2K')
  await expect(button(page, 'Get Bits, 2K Bits')).toBeVisible({ timeout: 1500 })
  expect(await writes(page)).toMatchObject([{ name: 'TallyCheer', variables: {
    input: { content: 'Cheer600 Well done', bits: 600, targetID: '1', shouldCheerAnyway: false },
  } }])
})

test('bonus claims refresh the authoritative balance inside the Channel Points panel', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    let claimed = false
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => {
      if (name === 'TallyClaimBonus') {
        claimed = true
        return { claimCommunityPoints: { claim: { id: 'bonus', pointsEarnedTotal: 50 }, currentPoints: 4150, error: null } }
      }
      if (name === 'TallyRewards') return {
        currentUser: { id: '42' }, user: { id: '1', channel: { id: '1',
          self: { communityPoints: { balance: claimed ? 4150 : 4100, availableClaim: claimed ? null : { id: 'bonus' } } },
          communityPointsSettings: { isEnabled: true, name: 'Pebbles', customRewards: [], automaticRewards: [] },
        } },
      }
    }
  })
  await button(page, 'Channel Points balance').click()
  await page.getByRole('button', { name: /Claim bonus/ }).click()
  expect(await writes(page)).toEqual([])
  await button(page, 'Confirm claim').click()
  await expect(page.getByRole('dialog', { name: 'Channel Points' })).toContainText('4150 Pebbles')
  expect(await writes(page)).toMatchObject([{ name: 'TallyClaimBonus', variables: { input: { channelID: '1', claimID: 'bonus' } } }])
})

test.describe('touch actions', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 810 } })
  test('open actions on a narrow phone without marking the message or leaving the feed', async ({ page }) => {
    const { draft } = await open(page)
    await button(page, 'Message actions for @river').tap()
    await button(page, 'Reply to @river').tap()
    await expect(page.locator('.reply-to')).toContainText('Replying to @river')
    await expect(draft).toBeFocused()
    await expect(page.getByRole('separator', { name: 'Read up to here' })).toHaveCount(0)
    expect(await page.locator('.chat').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  })
})

test('an unavailable participant list keeps local authors and the composer accessible', async ({ page }) => {
  const { draft } = await open(page)
  await draft.fill('Still here')
  await button(page, 'Recent chatters').click()
  await button(page, 'People in chat').click()
  const panel = page.getByRole('dialog', { name: 'People in chat' })
  await expect(panel.getByRole('status')).toHaveText('Chatter list unavailable.')
  await panel.getByRole('button', { name: 'Recent chatters' }).click()
  await expect(page.getByRole('dialog', { name: 'Recent chatters' }).getByText('River')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(draft).toHaveValue('Still here')
  expect(await writes(page)).toHaveLength(0)
})

test('web links and viewer mentions respect spoiler boundaries and never fetch a preview', async ({ page }) => {
  const { log, push } = await open(page)
  let requests = 0
  page.on('request', req => { if (req.url().includes('example.org')) requests++ })
  push('@id=extra;user-id=81 :sky!s PRIVMSG #lake :@Viewer https://example.org/ok! https://twitch.tv/river ||https://example.org/hidden|| https://name@example.org/bad')
  await expect(log.getByRole('link')).toHaveCount(2)
  await expect(log.getByRole('link', { name: 'https://example.org/ok', exact: true })).toHaveAttribute('rel', /noreferrer/)
  await expect(log.getByRole('link', { name: 'https://twitch.tv/river' })).toHaveAttribute('href', 'https://tally.fkn.app/river')
  await expect(log.locator('mark')).toHaveText('@Viewer')
  expect(requests).toBe(0)
})

test('pause on hover and font size work without reconnecting or dropping new rows', async ({ page }) => {
  const { log, push } = await open(page)
  await button(page, 'Chat settings').click()
  await page.getByLabel('Pause scrolling on hover').check()
  await page.getByLabel('Chat font size').selectOption('18')
  await button(page, 'Done').click()
  await expect(log).toHaveCSS('font-size', '18px')
  const add = (i: number) => push('@id=extra' + i + ';user-id=81 :sky!s PRIVMSG #lake :Line ' + i)
  await page.mouse.move(10, 10)
  for (let i = 0; i < 45; i++) add(i)
  await expect(log.getByText('Line 44', { exact: true })).toBeInViewport()
  await log.hover()
  const start = await log.evaluate(el => el.scrollTop)
  for (let i = 45; i < 65; i++) add(i)
  const newest = log.getByText('Line 64', { exact: true })
  await expect(newest).toBeAttached()
  await expect(newest).not.toBeInViewport()
  expect(await log.evaluate(el => el.scrollTop)).toBe(start)
  await page.mouse.move(10, 10)
  await expect(newest).toBeInViewport()
})

test('popout chat opens a Tally-only view with no second player', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => {
    window.open = ((url: URL | string, target: string, flags: string) => {
      Reflect.set(window, 'popout', { url, target, flags })
      return null
    }) as typeof window.open
  })
  await page.goto('/lake')
  await button(page, 'Chat settings').click()
  const link = page.getByRole('link', { name: 'Popout chat' })
  await expect(link).toHaveAttribute('href', '/#/chat/lake')
  await link.click()
  expect(await page.evaluate(() => Reflect.get(window, 'popout'))).toMatchObject({
    url: 'https://tally.test/#/chat/lake', target: '_blank', flags: expect.stringContaining('noopener'),
  })
  await page.goto('/#/chat/lake')
  await expect(page.getByRole('link', { name: '#lake', exact: true })).toHaveAttribute('href', '/lake')
  await expect(page.getByText('Sign in to chat', { exact: true })).toBeVisible()
  await expect(page.locator('iframe,video')).toHaveCount(0)
  await expect(page.getByRole('log')).toBeVisible()
  await button(page, 'Chat settings').click()
  await expect(page.getByRole('link', { name: 'Popout chat' })).toHaveCount(0)
  await page.goto('/#/chat/lake/other')
  await expect(page.getByRole('log')).toHaveCount(0)
})

test('switching the deletion target cancels the pending confirmation for the previous message', async ({ page }) => {
  const { log } = await open(page, { mod: true })
  await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
  await log.locator('> div').first().hover()
  await button(page, 'Delete message from @river').click()
  await button(page, 'Delete message').click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  await log.locator('> div').last().hover()
  await button(page, 'Delete message from @viewer').click()
  const panel = page.getByRole('dialog', { name: 'Delete message' })
  await expect(panel).toContainText('My message')
  await page.evaluate(() => Reflect.get(window, 'finishGrant')())
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'chatOperations').some(
    (op: { name: string }) => op.name === 'TallyChatCheck'))).toBe(true)
  await expect(panel).toContainText('My message')
  expect(await writes(page)).toHaveLength(0)
  await expect(log.getByText('River', { exact: true })).toBeVisible()
})

test('a pin review keeps the selected row when that author posts again', async ({ page }) => {
  const { log, push } = await open(page, { mod: true })
  await log.getByRole('button', { name: 'River', exact: true }).click()
  push('@id=late;user-id=11;display-name=River :river!r PRIVMSG #lake :Another line')
  await expect(log.getByText('Another line')).toBeVisible()
  await button(page, 'Moderate').click()
  const panel = page.getByRole('dialog', { name: 'Moderation' })
  await panel.getByLabel('Action').selectOption('pin')
  await button(page, 'Review').click()
  expect(await panel.locator('blockquote').textContent()).toContain('Kappa [spoiler]')
  expect(await writes(page)).toEqual([])
})

test('a declined cheer requires a fresh review, and never blocks a different amount', async ({ page }) => {
  await open(page, { cheer: true })
  await page.evaluate(() => Reflect.set(window, 'denyChatWrite', true))
  await button(page, 'Cheer').click()
  const panel = page.getByRole('dialog', { name: 'Cheer' })
  await button(page, 'Review cheer').click()
  await button(page, 'Cheer 5 Bits').click()
  await expect(panel.getByRole('alert')).toBeVisible()
  await expect(button(page, 'Cheer 5 Bits')).toBeDisabled()
  await button(page, 'Back').click()
  await panel.getByRole('spinbutton').fill('10')
  await button(page, 'Review cheer').click()
  await expect(button(page, 'Cheer 10 Bits')).toBeEnabled({ timeout: 1000 })
  expect(await writes(page)).toEqual([])
})

test('closing a recent viewer card returns keyboard focus to Recent chatters', async ({ page }) => {
  await open(page)
  await button(page, 'Recent chatters').click()
  await page.getByRole('dialog', { name: 'Recent chatters' }).getByRole('button', { name: 'River' }).click()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Recent chatters')).toBeFocused({ timeout: 1000 })
})

test('Escape on reply controls keeps theater mode active', async ({ page }) => {
  const { log } = await open(page)
  await button(page, 'Chat settings').click()
  await page.getByRole('dialog', { name: 'Chat settings' }).getByLabel('Theater mode').check()
  await button(page, 'Done').click()
  await log.locator('> div').first().hover()
  await button(page, 'Reply to @river').click()
  await button(page, 'Cancel reply').press('Escape')
  await expect(page.locator('.reply-to')).toHaveCount(0)
  await expect(page.locator('.watch.theater')).toHaveCount(1, { timeout: 1000 })
})

test('shared chat and Channel Points highlights stay distinguishable and filter by room', async ({ page }) => {
  const { log, push } = await open(page, { mod: true })
  push('@id=shared;user-id=17;source-room-id=99;room-id=1 :willow!w PRIVMSG #lake :Shared')
  push('@id=local;user-id=18;room-id=1;msg-id=highlighted-message :briar!b PRIVMSG #lake :Local')
  await expect(log.getByRole('img', { name: 'Shared chat' })).toBeVisible()
  await expect(log.getByRole('img', { name: 'Highlighted message' })).toBeVisible()
  await expect(button(page, 'Delete message from @willow')).toHaveCount(0)
  await button(page, 'Chat settings').click()
  await page.getByLabel('Hide messages from other channels').check()
  await button(page, 'Done').click()
  await expect(log.getByText('Shared', { exact: true })).toHaveCount(0)
  await expect(log.getByText('Local', { exact: true })).toBeVisible()
})

test('an emote reward lists the actual choices and spends only for the selected emote', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => {
      if (name === 'TallyUnlockChosenSubscriberEmote') return { unlockChosenSubscriberEmote: { balance: 3600, error: null } }
      if (name === 'TallyRewards') return {
        currentUser: { id: '42' }, user: { id: '1', channel: { id: '1',
          self: { communityPoints: { balance: 4100 } },
          communityPointsSettings: { isEnabled: true, name: 'Pebbles', customRewards: [], automaticRewards: [{
            type: 'CHOSEN_SUB_EMOTE_UNLOCK', id: 'gift', cost: 500, isEnabled: true, isInStock: true, pricingType: 'POINTS',
          }], emoteVariants: [{ isUnlockable: true, emote: { id: '123', token: 'Snow' } }] },
        } },
      }
    }
  })
  await button(page, 'Channel Points balance').click()
  await page.getByRole('button', { name: /Unlock an emote/ }).click()
  const confirm = button(page, 'Redeem for 500 points')
  await expect(confirm).toBeDisabled()
  await button(page, 'Snow').click()
  expect(await writes(page)).toEqual([])
  await confirm.click()
  await expect(button(page, 'Channel Points balance')).toHaveText('3.6K')
  expect(await writes(page)).toMatchObject([{ name: 'TallyUnlockChosenSubscriberEmote', variables: {
    input: { cost: 500, emoteID: '123', channelID: '1' },
  } }])
})
