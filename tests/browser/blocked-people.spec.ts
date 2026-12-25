import { expect, test, type Page } from '@playwright/test'
import { button } from './chat-fixture'
import { choose, serve, slowEnd, stored } from './fixture'

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
const lost = (page: Page) => page.getByText('Couldn’t load the people you blocked.')
const settings = async (page: Page) => {
  await button(page, 'Chat settings').click()
  await expect(page.getByLabel('Show timestamps')).toBeVisible()
}
const asked = (page: Page, operation: string) => page.evaluate(operation => (Reflect.get(window, 'chatOperations') ?? [])
  .filter(({ name }: { name: string }) => name === operation).length, operation)

/** A guest in a room where River talks, also before the visit and in the pin. On Twitch, the guest's account may have blocked River. */
const room = async (page: Page, chat: { mod?: boolean, blocked: string[] | null }) => {
  await serve(page, 'dist')
  await slowEnd(page)
  await page.addInitScript(chat => {
    Object.assign(window, {
      fixtureReturning: true, catalogPage: true, channelPage: true, fixtureFollows: { lake: 'off' }, accountOptions: { recent: true, late: true, chat },
    })
  }, chat)
  const startedAt = new Date().toISOString()
  await page.route('https://gql.twitch.tv/gql', route => route.fulfill({ headers, json: route.request().postData()?.includes('TallyRoomEvents') ? {
    data: { user: { id: '1', login: 'lake', viewablePoll: {
      id: 'poll', title: 'Play?', startedAt, status: 'ACTIVE', durationSeconds: 90,
      choices: ['Puzzle', 'Quiz'].map(title => ({ id: title, title, votes: { total: 1 } })),
    }, channel: { id: '1', pinnedChatMessages: { edges: [{ node: {
      id: 'pin', type: 'MOD', startsAt: startedAt, endsAt: null, pinnedMessage: {
        id: 'message', sentAt: startedAt, deletedAt: null, sender: { id: '11', login: 'river' }, content: { text: 'Pinned words' },
      },
    } }] } } } },
  } : {} }))
  let push!: (line: string) => void
  let joined = ''
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, socket => {
    push = line => socket.send(line + '\r\n')
    socket.onMessage(command => {
      if (String(command).startsWith('NICK')) push(':tmi.twitch.tv 001 guest :ready')
      if (!String(command).startsWith('JOIN')) return
      joined = String(command).split('#')[1]!.trim()
      push('@room-id=1 :tmi.twitch.tv ROOMSTATE #' + joined)
    })
  })
  const enter = async (login: string) => {
    await page.goto('/#/live/' + login)
    await expect.poll(() => joined).toBe(login)
  }
  await enter('lake')
  const log = page.getByRole('log')
  /** River cheers, and then Moss, who shows that both have arrived. */
  const cheer = async (words: string) => {
    push('@id=r' + joined + ';user-id=11;bits=5;display-name=River :river!r PRIVMSG #' + joined + ' :Cheer5 ' + words)
    push('@id=m' + joined + ';user-id=9;bits=5;display-name=Moss :moss!m PRIVMSG #' + joined + ' :Cheer5 ' + words)
    await expect(log.getByRole('button', { name: 'Moss', exact: true })).toBeVisible()
  }
  return { log, river: log.getByRole('button', { name: 'River', exact: true }), cheer, enter }
}

for (const mod of [false, true]) {
  test('people blocked on Twitch are ' + (mod ? 'all there for a moderator' : 'nowhere in a room'), async ({ page }) => {
    await choose(page, { chat: { sound: true, highlight: 'ping' }, overScreen: { enabled: true, textAnimation: 'none', slowModeMs: 0 } })
    await page.addInitScript(() => {
      const start = OscillatorNode.prototype.start
      OscillatorNode.prototype.start = function (...args) {
        Reflect.set(window, 'sounds', (Reflect.get(window, 'sounds') ?? 0) + 1)
        start.apply(this, args)
      }
      new MutationObserver(() => {
        if (document.querySelector('.messages')?.textContent?.includes('Before joining')) Reflect.set(window, 'shown', true)
      }).observe(document, { childList: true, subtree: true })
    })
    const { log, river, cheer } = await room(page, { mod, blocked: ['river'] })
    const count = mod ? 1 : 0
    await button(page, 'Sign in to chat').click()
    await expect(log.locator('.chat-text')).toHaveText([...mod ? ['Before joining'] : [], 'Earlier chatter', 'Last wave'])
    // Not for a moment either.
    expect(await page.evaluate(() => !!Reflect.get(window, 'shown'))).toBe(mod)
    await expect(page.getByText('Play?')).toBeVisible()
    await expect(page.getByText('Pinned words')).toHaveCount(count)

    await button(page, 'Activity feed').click()
    // Only messages that arrive while the picture moves are shown over it.
    await expect.poll(() => page.locator('.main-video').evaluate((v: HTMLVideoElement) => !v.paused && !v.seeking && v.readyState > 2)).toBe(true)
    await cheer('ping')
    const lines = page.locator('.player .screen-message')
    await expect(lines.filter({ hasText: 'Moss' })).toHaveCount(1)
    await expect(lines.filter({ hasText: 'River' })).toHaveCount(count)
    await expect(river).toHaveCount(2 * count)
    // Moss alone is heard, also by a moderator.
    expect(await page.evaluate(() => Reflect.get(window, 'sounds'))).toBe(1)
    const activity = page.getByRole('region', { name: 'Activity feed' })
    await expect(activity.getByText('Moss cheered')).toBeVisible()
    await expect(activity.getByText('River cheered')).toHaveCount(count)

    await page.evaluate(() => {
      Reflect.get(window, 'accountOptions').chat.handle = (name: string) => name === 'TallyChatters' ? {
        currentUser: { id: '42' }, channel: { id: '1', chatters: { count: 2, viewers: [{ login: 'river' }, { login: 'oak' }] } },
      } : undefined
    })
    await button(page, 'Recent chatters').click()
    await button(page, 'People in chat').click()
    const people = page.getByRole('dialog', { name: 'People in chat' })
    await expect(people.getByRole('button', { name: 'oak' })).toBeVisible()
    await expect(people.getByRole('button', { name: 'river' })).toHaveCount(count)
    await settings(page)
    await expect(lost(page)).toHaveCount(0)
  })
}

test('Twitch names the blocked people once for every room of a sign-in, and Log Out brings them back', async ({ page }) => {
  const { log, river, cheer, enter } = await room(page, { blocked: ['river'] })
  await button(page, 'Sign in to chat').click()
  await expect(log).toContainText('Earlier chatter')
  await enter('studio')
  await expect.poll(() => asked(page, 'TallyChat')).toBe(2)
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  await cheer('in the next room')
  await expect(river).toHaveCount(0)
  expect(await asked(page, 'TallyBlocked')).toBe(1)
  await settings(page)
  await page.getByLabel('Anonymous chat').check()
  await expect(page.getByTitle('Bits balance')).toHaveCount(0)
  await expect(river).toHaveCount(0)
  await page.getByLabel('Anonymous chat').uncheck()
  await button(page, 'Done').click()
  expect(JSON.stringify(await stored(page))).not.toContain('river')

  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await expect(river).toHaveCount(1)
  await page.evaluate(() => Reflect.set(window, 'fixtureReturning', true))
  await button(page, 'Sign in to chat').click()
  await expect(river).toHaveCount(0)
  expect(await asked(page, 'TallyBlocked')).toBe(2)
})

for (const denied of [false, true]) {
  test('chat settings say that the blocked people are missing after ' + (denied ? 'a no to FKN' : 'a failure at Twitch'), async ({ page }) => {
    await page.addInitScript(denied => Reflect.set(window, 'denyEvaluation', denied), denied)
    const { river, cheer } = await room(page, { blocked: null })
    await cheer('for all')
    await settings(page)
    await expect(lost(page)).toHaveCount(0)
    await button(page, 'Done').click()
    await button(page, 'Sign in to chat').click()
    if (!denied) await expect(page.getByTitle('Bits balance')).toBeVisible()
    await settings(page)
    await expect(lost(page)).toBeVisible()
    await expect(river).not.toHaveCount(0)
    await page.getByLabel('Anonymous chat').check()
    await expect(lost(page)).toHaveCount(0)
    await page.getByLabel('Anonymous chat').uncheck()
    await expect(lost(page)).toBeVisible()
    await page.evaluate(() => {
      Reflect.set(window, 'denyEvaluation', false)
      Reflect.get(window, 'accountOptions').chat.blocked = ['river']
    })
    // They also come with the identity that another panel asks for.
    await button(page, denied ? 'People in chat' : 'Retry').click()
    await expect(lost(page)).toHaveCount(0)
    await expect(river).toHaveCount(0)
  })
}

for (const refused of [false, true]) {
  test('chat settings wait for a read that begins with the viewer’s return, before ' + (refused ? 'a no to FKN' : 'a failure at Twitch'), async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      if (window === top) sessionStorage.setItem('tally.reconnect', '1')
    })
    await room(page, { blocked: null })
    await expect.poll(() => asked(page, 'TallyPlaybackBenefit')).toBe(1)
    await expect(page.getByTitle('Channel controls')).toHaveCount(0)
    await settings(page)
    await expect(lost(page)).toHaveCount(0)
    await page.evaluate(refused => {
      Reflect.set(window, 'denyAccountRead', refused)
      Reflect.deleteProperty(document, 'hidden')
      document.dispatchEvent(new Event('visibilitychange'))
    }, refused)
    await expect(lost(page)).toBeVisible()
  })
}

for (const own of [false, true]) {
  test('people blocked on Twitch are ' + (own ? 'all there in the replay of one’s own stream' : 'nowhere in a replay'), async ({ page }) => {
    await serve(page, 'dist')
    await choose(page, { overScreen: { enabled: true, textAnimation: 'none', slowModeMs: 0 } })
    await page.addInitScript(viewerID => {
      if (window === top) sessionStorage.setItem('tally.reconnect', '1')
      Object.assign(window, {
        fixtureReturning: true, catalogPage: true, mediaPage: true, fixtureFollows: { studio: 'off' }, accountOptions: { chat: { viewerID, blocked: null } },
      })
    }, own ? '1' : '42')
    await page.route('https://gql.twitch.tv/gql', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      const { query, variables } = route.request().postDataJSON()
      const edges = variables.offset === 0 ? [1, 10].flatMap(time => ['River', 'Moss'].map(name => ({ node: {
        id: name + time, contentOffsetSeconds: time, commenter: { displayName: name, login: name.toLowerCase() },
        message: { fragments: [{ text: 'At second ' + time }] },
      } }))) : []
      return route.fulfill({ headers, json: { data: query.includes('query TallyVideoComments') ? { video: { comments: { edges } } } : query.includes('query TallyVideo(') ? {
        video: { id: '123', title: 'Watercolor Afternoon', lengthSeconds: 24, owner: { id: '1', login: 'studio', displayName: 'Studio' } },
      } : {} } })
    })
    await page.goto('/#/video/123')
    const river = page.getByRole('log').getByRole('button', { name: 'River', exact: true })
    await expect(river).toHaveCount(1)
    await settings(page)
    await expect(lost(page)).toBeVisible()
    await page.evaluate(() => { Reflect.get(window, 'accountOptions').chat.blocked = ['river'] })
    await button(page, 'Retry').click()
    await expect(lost(page)).toHaveCount(0)
    await expect(river).toHaveCount(own ? 1 : 0)
    await page.locator('.main-video').evaluate((video: HTMLVideoElement) => { video.currentTime = 9.25 })
    const lines = page.locator('.player .screen-message').filter({ hasText: 'At second 10' })
    await expect(lines.filter({ hasText: 'Moss' })).toHaveCount(1)
    await expect(lines.filter({ hasText: 'River' })).toHaveCount(own ? 1 : 0)
  })
}
