import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const original = 'A field of sunflowers 🌻'
const post = (page: Page) => page.getByRole('button', { name: 'Chat', exact: true })
const chat = (page: Page) => page.getByRole('complementary', { name: 'Stream chat' })
const writes = (page: Page) => page.evaluate(() => (Reflect.get(window, 'chatOperations') ?? [])
  .filter((op: { write: boolean }) => op.write))

const connect = async (page: Page, options: Record<string, unknown> = {}, backend = 'native') => {
  await serve(page)
  await page.addInitScript(({ options, backend }) => {
    Object.assign(window, { fixtureReturning: true, channelPage: true, accountOptions: { chat: options } })
    if (backend === 'cloud') Reflect.set(window, 'extensionMissing', true)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => Reflect.set(window, 'wroteClipboard', true) } })
  }, { options, backend })
  await page.goto('/#/live/twitchdev')
  await page.getByText('Sign in to chat', { exact: true }).click()
  if (backend === 'cloud') await page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue').click()
  await expect(chat(page).getByTitle('Bits balance')).toBeVisible()
  const input = chat(page).getByLabel('Message', { exact: true })
  await input.fill(original)
  return input
}

const nativeOnly = async (page: Page) => {
  await expect(chat(page).getByRole('log')).toBeVisible()
  await expect(chat(page).locator('iframe')).toHaveCount(0)
  expect(await page.evaluate(() => (Reflect.get(window, 'framePaths') as string[]).filter(path => /\/chat(\/|$)/.test(path)))).toEqual([])
  expect(await page.evaluate(() => Reflect.has(window, 'wroteClipboard'))).toBe(false)
}

for (const backend of ['native', 'cloud']) {
  test(backend + ' sends once and keeps the player, feed and composer mounted', async ({ page }) => {
    const input = await connect(page, {}, backend)
    const video = await page.locator('.player video').elementHandle()
    const log = await chat(page).getByRole('log').elementHandle()
    if (backend === 'native') await input.press('Enter')
    else await post(page).click()
    await expect(input).toHaveValue('')
    await expect(input).toBeFocused()
    expect(await writes(page)).toEqual([{
      name: 'sendChatMessage', write: true, cookies: backend === 'native' ? 'native' : 'persistent',
      variables: { input: { message: original, channelID: '1', nonce: expect.stringMatching(/^[a-f0-9]{32}$/), replyParentMessageID: null } },
    }])
    await input.press('ArrowUp')
    await expect(input).toHaveValue(original)
    await input.press('ArrowDown')
    await expect(input).toHaveValue('')
    expect(await video?.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
    expect(await log?.evaluate(node => node.isConnected)).toBe(true)
    await nativeOnly(page)
  })
}

for (const [dropReason, message] of [
  ['AUTOMOD_HELD', 'Held for moderator review.'], ['USER_BANNED', 'You can’t chat in this channel.'],
  ['SUBS_ONLY', 'Only subscribers can chat.'], ['MSG_DUPLICATE', 'That message was already sent.'],
  ['UNEXPECTED', 'Message declined.'],
] as const) {
  test('preserves a draft and explains ' + dropReason + ' inside Tally', async ({ page }) => {
    const input = await connect(page, { dropReason })
    await post(page).click()
    await expect(chat(page).getByText(message, { exact: true })).toBeVisible()
    await expect(input).toHaveValue(original)
    expect(await writes(page)).toHaveLength(1)
    if (dropReason === 'AUTOMOD_HELD') await expect(post(page)).toBeDisabled()
    await nativeOnly(page)
  })
}

for (const mode of ['permission', 'account', 'channel', 'storage', 'restriction', 'hidden', 'redirect']) {
  test('never sends on a failed check for ' + mode, async ({ page }) => {
    const input = await connect(page)
    await page.evaluate(mode => {
      const opts = Reflect.get(window, 'accountOptions').chat
      if (mode === 'permission') Reflect.set(window, 'denyChatWrite', true)
      if (mode === 'storage') Reflect.set(window, 'denyAccountRead', true)
      if (mode === 'account') opts.viewerID = '91'
      if (mode === 'channel') opts.channelID = '2'
      if (mode === 'restriction') opts.restrictions = ['FOLLOWERS_ONLY']
      if (mode === 'hidden') Object.defineProperty(document, 'hidden', { value: true })
      if (mode === 'redirect') Reflect.set(window, 'failChatRead', true)
    }, mode)
    await post(page).click()
    await expect(chat(page).locator('.compose-feedback')).toBeVisible()
    await expect(input).toHaveValue(original)
    expect(await writes(page)).toEqual([])
    await nativeOnly(page)
  })
}

for (const outcome of ['uncertain', 'lost']) {
  test((outcome === 'uncertain' ? 'an ' : 'a ') + outcome + ' result never sends again on Enter or retry', async ({ page }) => {
    const input = await connect(page)
    await page.evaluate(outcome => {
      Reflect.get(window, 'accountOptions').chat.handle = (name: string) => {
        if (name !== 'sendChatMessage') return
        if (outcome === 'lost') throw Error('Uncertain acknowledgement')
        return { sendChatMessage: { dropReason: null, message: null } }
      }
    }, outcome)
    await post(page).click()
    await expect(chat(page).getByText('Send unconfirmed. Check chat.')).toBeVisible()
    await expect(post(page)).toBeDisabled()
    await input.press('Enter')
    await expect(input).toHaveValue(original)
    expect(await writes(page)).toHaveLength(1)
    await nativeOnly(page)
  })
}

for (const mode of ['edit', 'room', 'anonymous', 'sign-out']) {
  test('an unanswered permission cannot send after ' + mode, async ({ page }) => {
    const input = await connect(page)
    await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
    await input.press('Enter')
    await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
    await input.press('Enter')
    if (mode === 'edit') await input.fill('A new draft')
    if (mode === 'room') {
      const location = page.getByLabel('Channel or Twitch link')
      await location.fill('bobross')
      await location.press('Enter')
      await expect(input).toHaveValue('')
    }
    if (mode === 'anonymous') {
      await page.getByRole('button', { name: 'Chat settings' }).click()
      await page.getByLabel('Anonymous chat').check()
      await page.getByRole('button', { name: 'Done' }).click()
    }
    if (mode === 'sign-out') {
      await page.getByRole('button', { name: 'User menu' }).click()
      await page.getByRole('button', { name: 'Log Out', exact: true }).click()
      await expect(page.getByText('Sign in to chat', { exact: true })).toBeVisible()
    }
    await page.evaluate(() => Reflect.get(window, 'finishGrant')())
    if (mode === 'edit') {
      await expect(input).toHaveValue('A new draft')
      await expect(post(page)).toBeEnabled()
    } else await expect(page.getByTitle('Twitch account')).toHaveCount(0)
    await nativeOnly(page)
    expect(await writes(page)).toHaveLength(0)
  })
}

test('new room rules require acknowledgement and a separate send', async ({ page }) => {
  const input = await connect(page, { rules: ['Be kind.', 'No spoilers.'] })
  await input.press('Enter')
  const panel = page.getByRole('dialog', { name: 'Chat rules' })
  await expect(panel).toContainText('Be kind.')
  await expect(panel).toContainText('No spoilers.')
  await panel.getByRole('button', { name: 'I agree' }).click()
  await expect(input).toHaveValue(original)
  expect(await writes(page)).toHaveLength(0)
  await input.press('Enter')
  await expect(input).toHaveValue('')
  await input.fill('Not yet')
  await page.evaluate(() => { Reflect.get(window, 'accountOptions').chat.rules = ['New rule'] })
  await input.press('Enter')
  await expect(panel).toContainText('New rule')
  await expect(input).toHaveValue('Not yet')
  await nativeOnly(page)
  expect(await writes(page)).toHaveLength(1)
})

test('a moderator warning is separate from both agreeing to rules and sending', async ({ page }) => {
  const input = await connect(page, { warning: true, rules: ['Be kind.'] })
  await input.press('Enter')
  const panel = page.getByRole('dialog', { name: 'Chat rules' })
  await expect(panel).toContainText('No spoilers')
  expect(await writes(page)).toHaveLength(0)
  await panel.getByRole('button', { name: 'Acknowledge warning' }).click()
  await panel.getByRole('button', { name: 'I agree' }).click()
  await expect(input).toHaveValue(original)
  expect(await writes(page)).toMatchObject([{ name: 'TallyAcknowledge' }])
  await nativeOnly(page)
})

test('only explicit nonempty messages up to 500 code points submit, commands stay local', async ({ page }) => {
  const input = await connect(page)
  for (const value of ['', '   ', '🌻'.repeat(501)]) {
    await input.fill(value)
    await expect(post(page)).toBeDisabled()
    await input.press('Enter')
  }
  await input.fill('🌻'.repeat(500))
  await expect(post(page)).toBeEnabled()
  await input.fill('/w someone private')
  await input.press('Enter')
  await expect(input).toHaveValue('/w someone private')
  await expect(page.getByText('Unknown command. Try /help.')).toBeVisible()
  await input.fill('/help')
  await input.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Chat commands' })).toBeVisible()
  await page.keyboard.press('Escape')
  await input.fill('/me waves')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await input.dispatchEvent('keydown', { key: 'Enter', repeat: true })
  expect(await writes(page)).toEqual([])
  await input.press('Enter')
  await expect(input).toHaveValue('')
  expect(await writes(page)).toMatchObject([{ variables: { input: { message: '/me waves' } } }])
  await nativeOnly(page)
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

test('a lifted follower restriction permits the next deliberate message without reloading chat', async ({ page }) => {
  const input = await connect(page, { restrictions: ['FOLLOWERS_ONLY'] })
  await input.press('Enter')
  await expect(page.getByText('Only eligible followers can chat.')).toBeVisible()
  expect(await writes(page)).toHaveLength(0)
  await page.evaluate(() => { Reflect.get(window, 'accountOptions').chat.restrictions = [] })
  await input.press('Enter')
  await expect(input).toHaveValue('', { timeout: 1500 })
  expect(await writes(page)).toHaveLength(1)
  await nativeOnly(page)
})

test('a failed account read leaves the same draft ready for an explicit retry', async ({ page }) => {
  const input = await connect(page)
  await page.evaluate(() => Reflect.set(window, 'failChatRead', true))
  await input.press('Enter')
  await expect(chat(page).locator('.compose-feedback')).toBeVisible()
  await expect(post(page)).toBeEnabled({ timeout: 1000 })
  await expect(input).toHaveValue(original)
  expect(await writes(page)).toEqual([])
  await page.evaluate(() => Reflect.set(window, 'failChatRead', false))
  await input.press('Enter')
  await expect(input).toHaveValue('')
  expect(await writes(page)).toHaveLength(1)
})

test('an eligible follower can send once, and a fresh follow check protects the next draft', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'fixtureFollows', { twitchdev: 'always' }))
  const input = await connect(page, { restrictions: ['FOLLOWERS_ONLY'], chatSettings: { followersOnlyDurationMinutes: 10 } })
  await input.press('Enter')
  await expect(input).toHaveValue('')
  expect(await writes(page)).toHaveLength(1)
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => name === 'TallyChatCheck' ? {
      currentUser: { id: '42', login: 'viewer' },
      user: { id: '1', login: 'twitchdev', chatSettings: { rules: [], followersOnlyDurationMinutes: 10 },
        self: { follower: { followedAt: new Date().toISOString() }, chatRestrictedReasons: ['FOLLOWERS_ONLY'] } },
    } : undefined
  })
  await input.fill('Keep this draft')
  await input.press('Enter')
  await expect(chat(page).getByText('Only eligible followers can chat.')).toBeVisible()
  await expect(input).toHaveValue('Keep this draft')
  expect(await writes(page)).toHaveLength(1)
})

test('inactive room modes in chatRestrictedReasons and null reasons still allow sending', async ({ page }) => {
  const input = await connect(page, {
    restrictions: ['SUBSCRIBERS_ONLY', 'SLOW_MODE'],
    chatSettings: { isSubscribersOnlyModeEnabled: false, slowModeDurationSeconds: null, followersOnlyDurationMinutes: 10 },
  })
  await post(page).click()
  await expect(input).toHaveValue('')
  expect(await writes(page)).toHaveLength(1)
  await page.evaluate(() => {
    const opts = Reflect.get(window, 'accountOptions').chat
    opts.restrictions = null
    opts.handle = (name: string) => name === 'TallyChatCheck'
      ? {
        currentUser: { id: '42', login: 'viewer', displayName: 'Viewer', chatColor: '#008000', bitsBalance: 2600 },
        user: {
          id: '1', login: 'twitchdev', chatSettings: { rules: [] },
          self: { isModerator: false, isVIP: false, chatRestrictedReasons: null, chatModeratorStrikeStatus: null },
        },
      }
      : undefined
  })
  await input.fill('Second message')
  await post(page).click()
  await expect(input).toHaveValue('')
  expect(await writes(page)).toHaveLength(2)
})

test('opening identity cannot lose an acknowledgement for the unchanged draft', async ({ page }) => {
  const input = await connect(page)
  await page.evaluate(() => {
    Reflect.get(window, 'accountOptions').chat.handle = (name: string) => {
      if (name === 'sendChatMessage') return new Promise(resolve => Reflect.set(window, 'finishSend', () =>
        resolve({ sendChatMessage: { message: { id: 'accepted' }, dropReason: null } })))
    }
  })
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishSend'))).toBe(true)
  await expect(chat(page).getByRole('button', { name: 'Chat identity' })).toBeDisabled({ timeout: 1000 })
  await page.evaluate(() => Reflect.get(window, 'finishSend')())
  await expect(input).toHaveValue('')
  await input.press('Enter')
  expect(await writes(page)).toHaveLength(1)
})

test('closing the emote picker during pagination leaves the next open able to load the complete list', async ({ page }) => {
  await connect(page)
  await page.evaluate(() => {
    let held = false
    Reflect.get(window, 'accountOptions').chat.handle = async (name: string, variables: { after: string }) => {
      if (name !== 'TallyEmotes') return
      if (variables.after && !held) {
        held = true
        await new Promise(resolve => Reflect.set(window, 'finishEmotes', resolve))
      }
      return { currentUser: { id: '42' }, channel: { id: '1', self: { availableEmoteSetsPaginated: {
        edges: [{ cursor: 'next', node: { emotes: [{ id: '1', token: variables.after ? 'Second' : 'First' }] } }],
        pageInfo: { hasNextPage: !variables.after },
      } } } }
    }
  })
  const show = chat(page).getByRole('button', { name: 'Choose emote' })
  await show.click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishEmotes'))).toBe(true)
  await chat(page).getByRole('button', { name: 'Close emotes' }).click()
  await expect(chat(page).getByRole('group', { name: 'Emotes' })).toHaveCount(0)
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await show.click()
  await page.evaluate(() => Reflect.get(window, 'finishEmotes')())
  await expect(chat(page).getByRole('button', { name: 'Second', exact: true })).toBeVisible({ timeout: 1600 })
  expect(await writes(page)).toHaveLength(0)
})
