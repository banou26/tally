import { expect, test, type Page } from '@playwright/test'
import { movableClock, serve } from './fixture'

/** A channel with a pinned message, a poll and a prediction, for a guest whose Twitch session Tally can open. */
const openRoom = async (page: Page, host: string) => {
  await serve(page)
  if (host === 'FKN Desktop') await page.addInitScript(() => Reflect.set(window, 'desktopBridge', 'current'))
  const startedAt = new Date().toISOString()
  const poll = {
    id: 'poll', title: 'Play?', startedAt, status: 'ACTIVE', durationSeconds: 90,
    choices: [{ id: 'p', title: 'Puzzle', votes: { total: 1 } }, { id: 'q', title: 'Quiz', votes: { total: 2 } }],
  }
  const prediction = {
    id: 'predict', title: 'First try?', createdAt: startedAt, status: 'ACTIVE', predictionWindowSeconds: 90,
    outcomes: [{ id: 'a', title: 'Yes', totalPoints: 100 }, { id: 'b', title: 'No', totalPoints: 50 }],
  }
  await page.addInitScript(({ poll, prediction }) => {
    let predicted = false
    Object.assign(window, {
      channelPage: true, catalogPage: true, fixtureReturning: true,
      accountOptions: { chat: { handle: (name: string) => {
        const currentUser = { id: '42', predictionsSettings: { hasAcceptedTOS: true } }
        const user = { id: '1', login: 'lake' }
        if (name === 'TallyPollCheck') return { currentUser, user: { ...user, viewablePoll: { ...poll, self: { voter: null } } } }
        if (name === 'TallyVoteInPoll') {
          const answer = { voteInPoll: { voter: { id: 'voted' }, error: null } }
          return Reflect.get(window, 'holdVote') ? new Promise(resolve => Reflect.set(window, 'finishVote', () => resolve(answer))) : answer
        }
        if (name === 'TallyPredictionCheck') return {
          currentUser, predictionEvent: { id: 'predict', self: { restriction: null } },
          user: { ...user, channel: {
            id: '1', predictionSettings: { isEligibleForPredictions: true }, activePredictionEvents: [prediction],
            self: { communityPoints: { balance: predicted ? 3500 : 4100 }, recentPredictions: predicted ? [
              { id: 'bet', points: 600, outcome: { id: 'a' }, event: { id: 'predict' } },
            ] : [] },
          } },
        }
        if (name === 'TallyMakePrediction') {
          predicted = true
          const answer = { makePrediction: { error: null } }
          return Reflect.get(window, 'holdVote') ? new Promise(resolve => Reflect.set(window, 'finishVote', () => resolve(answer))) : answer
        }
      } } },
    })
  }, { poll, prediction })
  await page.route('https://gql.twitch.tv/gql', route => {
    const request = route.request().postData() ?? ''
    return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: request.includes('query TallyRoomEvents') ? {
      data: { user: { id: '1', login: 'lake', viewablePoll: poll, channel: {
        id: '1', activePredictionEvents: [prediction], pinnedChatMessages: { edges: [{ node: {
          id: 'pin', type: 'MOD', startsAt: startedAt, endsAt: null, pinnedMessage: {
            id: 'message', sentAt: startedAt, deletedAt: null, sender: { id: '2', login: 'owl' },
            content: { text: 'No ||spoilers|| Kappa', fragments: request.includes('emoteID') ? [
              { text: 'No ||spoilers|| ' }, { text: 'Kappa', content: { emoteID: '25' } },
            ] : undefined },
          },
        } }] },
      } } },
    } : {} })
  })
  let remove!: () => void
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, socket => {
    remove = () => socket.send('@target-msg-id=message :tmi.twitch.tv CLEARMSG #lake :Deleted\r\n')
    socket.onMessage(command => {
      if (String(command).startsWith('NICK')) socket.send(':tmi.twitch.tv 001 guest :ready\r\n')
      if (String(command).startsWith('JOIN')) socket.send('@room-id=1 :tmi.twitch.tv ROOMSTATE #lake\r\n')
    })
  })
  await page.goto('/lake')
  const chat = page.getByRole('complementary', { name: 'Stream chat' })
  const button = (name: string) => chat.getByRole('button', { name, exact: true })
  const writes = () => page.evaluate(() => Reflect.get(window, 'chatOperations').filter((op: { write: boolean }) => op.write))
  /** Connect the Twitch account and choose Puzzle. */
  const choose = async () => {
    await button('Poll').click()
    await button('Sign in to vote').click()
    await expect(button('Channel Points balance')).toBeVisible()
    await button('Poll').click()
    await chat.getByRole('radio', { name: 'Puzzle' }).check()
  }
  return { chat, button, writes, choose, remove: () => remove() }
}

// FKN Desktop hides the page while it asks. The ballot has to be there still when the answer comes.
for (const host of ['extension', 'FKN Desktop']) test('with the ' + host + ', a free vote and prediction require separate viewer choices, and removing a pin retires the text', async ({ page }) => {
  const { chat, button, writes, remove } = await openRoom(page, host)
  await expect(button('Pinned message')).toContainText('No [spoiler]')
  const emote = button('Pinned message').getByAltText('Kappa')
  await expect(emote).toBeVisible()
  await expect(emote).toHaveAttribute('src', /emoticons\/v2\/25\//)
  await expect(button('Pinned message').locator('a, button')).toHaveCount(0)
  for (const [kind, question] of [['Poll', 'Play?'], ['Prediction', 'First try?']] as const) {
    const event = button(kind)
    await expect(event.getByText(question, { exact: true })).toBeVisible({ timeout: 1200 })
    await expect(event.locator('time')).toHaveText(/1:\d{2}/)
    expect((await event.boundingBox())!.width).toBeGreaterThan((await chat.boundingBox())!.width * .85)
  }
  await button('Poll').click()
  await expect(chat.getByRole('radio')).toHaveCount(0)
  await button('Sign in to vote').click()
  await expect(button('Channel Points balance')).toBeVisible()
  await button('Poll').click()
  await chat.getByRole('radio', { name: 'Puzzle' }).check()
  // An open ballot stays as it is while the search, or chat that follows a late picture, covers it.
  await button('Search messages').click()
  await expect(button('Poll')).toBeHidden()
  await button('Search messages').click()
  await expect(chat.getByRole('radio', { name: 'Puzzle' })).toBeChecked()
  expect(await writes()).toEqual([])
  await button('Free vote').click()
  await expect(chat.getByRole('status').filter({ hasText: 'Voted' })).toBeVisible()
  await button('Poll').click()
  await button('Prediction').click()
  await chat.getByRole('radio', { name: 'Yes' }).check()
  await chat.getByRole('spinbutton', { name: 'Channel Points' }).fill('600')
  expect(await writes()).toHaveLength(1)
  await button('Predict with 600 points').click()
  await expect(button('Channel Points balance')).toHaveText('3.5K')
  expect(await writes()).toMatchObject([
    { name: 'TallyVoteInPoll', variables: { input: { pollID: 'poll', choiceID: 'p' } } },
    { name: 'TallyMakePrediction', variables: { input: { eventID: 'predict', outcomeID: 'a', points: 600 } } },
  ])
  remove()
  await expect(button('Pinned message')).toHaveCount(0)
  await expect(chat.locator('iframe')).toHaveCount(0)
})

test('in FKN Desktop a ballot outlives another tab of the room, a closed question and an answer after 46 seconds', async ({ page }) => {
  await movableClock(page)
  const { chat, button, writes, choose } = await openRoom(page, 'FKN Desktop')
  await choose()
  const puzzle = chat.getByRole('radio', { name: 'Puzzle' })
  await chat.getByRole('tab', { name: 'Moments' }).click()
  await expect(puzzle).toBeHidden()
  await chat.getByRole('tab', { name: 'Chat' }).click()
  await expect(puzzle).toBeChecked()
  await page.evaluate(() => Reflect.set(window, 'denyChatWrite', true))
  await button('Free vote').click()
  await expect(chat.getByRole('status').filter({ hasText: 'Permission declined. If FKN Desktop no longer asks, restart it.' })).toBeVisible()
  await button('Poll').click()
  await button('Poll').click()
  await puzzle.check()
  await page.evaluate(() => Object.assign(window, { denyChatWrite: false, holdChatWrite: true }))
  await button('Free vote').click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishGrant'))).toBe(true)
  await page.clock.fastForward(46_000)
  expect(await writes()).toEqual([])
  await page.evaluate(() => Reflect.get(window, 'finishGrant')())
  await expect(chat.getByRole('status').filter({ hasText: 'Voted' })).toBeVisible()
  expect(await writes()).toHaveLength(1)
})

test('what became of a vote or a prediction shows also when the answer came while the viewer was in another tab', async ({ page }) => {
  const { chat, button, writes, choose } = await openRoom(page, 'extension')
  await choose()
  const away = async (answer: string) => {
    await expect.poll(() => page.evaluate(answer => Reflect.has(window, answer), answer)).toBe(true)
    await page.evaluate(answer => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
      Reflect.get(window, answer)()
    }, answer)
    await expect(chat.getByRole('button', { name: /^(Free vote|Predict with)/, disabled: true })).toHaveCount(0)
    await page.evaluate(() => {
      Reflect.deleteProperty(window, 'finishVote')
      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }
  const vote = button('Free vote')
  await page.evaluate(() => Object.assign(window, { holdChatWrite: true, denyChatWrite: true }))
  await vote.click()
  await away('finishGrant')
  await expect(chat.getByRole('status').filter({ hasText: /^Permission declined\.$/ })).toBeVisible()
  await button('Poll').click()
  await button('Poll').click()
  await chat.getByRole('radio', { name: 'Puzzle' }).check()
  await page.evaluate(() => Object.assign(window, { holdChatWrite: false, denyChatWrite: false, holdVote: true }))
  await vote.click()
  await away('finishVote')
  await expect(chat.getByRole('status').filter({ hasText: 'Voted' })).toBeVisible()
  expect(await writes()).toHaveLength(1)
  await button('Poll').click()
  await button('Prediction').click()
  await chat.getByRole('radio', { name: 'Yes' }).check()
  await chat.getByRole('spinbutton', { name: 'Channel Points' }).fill('600')
  await button('Predict with 600 points').click()
  await away('finishVote')
  await expect(chat.getByRole('status').filter({ hasText: 'Predicted 600 points' })).toBeVisible()
  await expect(button('Channel Points balance')).toHaveText('3.5K')
  expect(await writes()).toHaveLength(2)
})

test('a new channel prediction appears during playback, survives a failed refresh and locks when voting closes', async ({ page }) => {
  await page.clock.install()
  await serve(page, 'dist')
  await page.addInitScript(() => Object.assign(window, { catalogPage: true, channelPage: true }))
  let calls = 0
  const createdAt = new Date().toISOString()
  const event = {
    id: 'prediction', title: 'Win the round?', status: 'ACTIVE', createdAt, predictionWindowSeconds: 90,
    outcomes: [{ id: 'won', title: 'Win', totalPoints: 100 }, { id: 'lost', title: 'Lose', totalPoints: 50 }],
  }
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID, Content-Type' }
    if (!route.request().postData()?.includes('query TallyRoomEvents')) return route.fulfill({ headers, json: {} })
    calls++
    if (calls === 3) return route.fulfill({ headers, status: 503, body: 'unavailable' })
    return route.fulfill({ headers, json: { data: { user: { id: '1', login: 'lake', channel: {
      id: '1', activePredictionEvents: calls === 2 ? [event] : [],
      lockedPredictionEvents: calls > 3 ? [{ ...event, status: 'LOCKED' }] : [],
    } } } } })
  })
  await page.goto('/#/live/lake')
  const prediction = page.getByRole('button', { name: 'Prediction', exact: true })
  await expect.poll(() => calls).toBe(1)
  await expect(prediction).toHaveCount(0)
  await page.clock.fastForward(11_000)
  await expect(prediction).toBeVisible()
  await prediction.click()
  await expect(page.getByRole('button', { name: 'Sign in to predict' })).toBeVisible()
  await page.clock.fastForward(11_000)
  await expect.poll(() => calls).toBe(3)
  await expect(prediction).toHaveAttribute('aria-expanded', 'true')
  await page.clock.fastForward(11_000)
  await expect(prediction).toContainText('Locked')
  await prediction.click()
  await expect(page.getByText('100 pts · 67%')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in to predict' })).toHaveCount(0)
  await expect(page.getByRole('spinbutton')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'chatOperations') ?? [])).toEqual([])
})

test('the moderator removes the exact pin after confirmation, keeping the original row in chat', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => {
    Object.assign(window, {
      channelPage: true, catalogPage: true, fixtureReturning: true,
      accountOptions: { chat: { mod: true, handle: (name: string) => {
        if (name === 'TallyUnpin') return { unpinChatMessage: { unpinnedChatMessage: { id: 'pin-1' }, error: null } }
      } } },
    })
  })
  await page.route('https://gql.twitch.tv/gql', route => {
    const startsAt = new Date().toISOString()
    const data = { user: { id: '1', login: 'lake', channel: { id: '1', pinnedChatMessages: {
      edges: [{ node: { id: 'pin-1', type: 'MOD', startsAt, endsAt: null,
        pinnedMessage: { id: 'abc', deletedAt: null, sender: { id: '11', login: 'owl' }, content: { text: 'Hello' } } } }],
    } } } }
    return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' },
      json: route.request().postData()?.includes('TallyRoomEvents') ? { data } : {} })
  })
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, socket => socket.onMessage(command => {
    if (String(command).startsWith('NICK')) socket.send(':tmi.twitch.tv 001 guest :ready\r\n')
    if (String(command).startsWith('JOIN')) socket.send(
      '@room-id=1 :tmi.twitch.tv ROOMSTATE #lake\r\n@id=abc;user-id=11 :owl!o PRIVMSG #lake :Hello\r\n')
  }))
  await page.goto('/lake')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Sign in to chat').click()
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  await button('Pinned message').click()
  await button('Unpin').click()
  const writes = () => page.evaluate(() => Reflect.get(window, 'chatOperations').filter((op: { write: boolean }) => op.write))
  expect(await writes()).toEqual([])
  await button('Confirm unpin').click()
  await expect(button('Pinned message')).toHaveCount(0)
  await expect(page.getByRole('log')).toContainText('Hello')
  expect(await writes()).toMatchObject([{ name: 'TallyUnpin', variables: { input: { id: 'pin-1', reason: 'UNPIN' } } }])
})
