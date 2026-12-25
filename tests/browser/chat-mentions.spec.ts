import { expect, test, type Page } from '@playwright/test'
import { button, open } from './chat-fixture'
import { choose, stored } from './fixture'

type Line = [name: string, text: string, tags?: string]
const toViewer = ';reply-parent-msg-id=mine;reply-parent-user-id=42'
const room = async (page: Page, dir?: string) => {
  const { push, ...chat } = await open(page, { blocked: ['cedar'] }, dir)
  /** All lines arrive in one go, so that no time passes between them. The same words again are the same message. */
  const say = async (...lines: Line[]) => {
    push(lines.map(([name, text, tags = '']) => `@id=${text.replace(/\W/g, '')}${tags} :${name}!${name} PRIVMSG #lake :${text}`).join('\r\n'))
    await expect(chat.log).toContainText(lines.at(-1)![1])
  }
  return { ...chat, push, say }
}
const settings = async (page: Page, ...labels: string[]) => {
  await button(page, 'Chat settings').click()
  for (const label of labels) await page.getByLabel(label, { exact: true }).click()
  await button(page, 'Done').click()
}

test('a mention or reply makes one short sound at a time, when it is new and somebody else’s', async ({ page }) => {
  await page.clock.install()
  // A moved clock can leave the picture behind for a moment, and a highlight is silent while chat waits for the picture.
  await choose(page, { chat: { hideCommands: true, sync: false, highlight: 'ping' } })
  await page.addInitScript(() => {
    const sounds = { started: 0, connected: 0 }
    Reflect.set(window, 'sounds', sounds)
    const { start } = OscillatorNode.prototype
    const { connect, disconnect } = AudioNode.prototype
    Object.assign(OscillatorNode.prototype, { start(...args: number[]) {
      sounds.started++
      Reflect.apply(start, this, args)
    } })
    Object.assign(AudioNode.prototype, {
      connect(target: AudioNode) {
        if (target instanceof AudioDestinationNode) sounds.connected++
        return Reflect.apply(connect, this, [target])
      },
      disconnect() {
        sounds.connected--
        Reflect.apply(disconnect, this, [])
      },
    })
  })
  const { log, say, push, drop } = await room(page)
  const sounds = () => page.evaluate(() => Reflect.get(window, 'sounds'))
  const pause = async () => {
    await button(page, 'More chat tools').click()
    await button(page, 'Pause chat').click()
  }
  await settings(page, 'Sound on highlights')
  await say(['wave', 'Hello @viewer'], ['wave', 'Gone soon'])
  await pause()
  // A paused chat shows no new message, but that an older one is removed.
  push('@id=silent :wave!w PRIVMSG #lake :ping in a pause\r\n@target-msg-id=Gonesoon :tmi.twitch.tv CLEARMSG #lake :Gone soon')
  await expect(log).not.toContainText('Gone soon')
  await button(page, 'Resume chat').click()
  await settings(page, 'Sound on highlights', 'Sound on mentions and replies')

  await button(page, 'River').click()
  await button(page, 'Mute here').click()
  await say(['river', '@viewer from a muted one'], ['cedar', '@viewer from a blocked one'], ['viewer', '@viewer to myself', ';user-id=42'],
    ['wave', '!so @viewer'], ['wave', 'Nothing for anybody'])
  // Twitch's earlier messages come again with the account.
  await page.evaluate(() => { Reflect.get(window, 'accountOptions').recent = 'Hi @viewer, long ago' })
  await settings(page, 'Anonymous chat')
  await settings(page, 'Anonymous chat')
  await expect(log).toContainText('long ago')
  await drop()
  await say(['wave', 'Hello @viewer'], ['wave', 'Back again'])
  expect(await sounds()).toEqual({ started: 0, connected: 0 })

  // From here on time passes only when the test says so.
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
  await pause()
  push('@id=heard :wave!w PRIVMSG #lake :@viewer in a pause')
  await expect.poll(sounds).toEqual({ started: 1, connected: 1 })
  await button(page, 'Resume chat').click()
  await page.clock.runFor(5000)
  await say(['moss', 'Too soon', toViewer])
  expect(await sounds()).toEqual({ started: 1, connected: 1 })
  await page.clock.runFor(1)
  await say(['moss', 'And you', toViewer])
  // The note before has let go of the speakers.
  expect(await sounds()).toEqual({ started: 2, connected: 1 })
  // A highlight does not wait, but the next mention waits for it.
  await settings(page, 'Sound on highlights')
  await page.clock.runFor(1000)
  await say(['wave', 'ping'])
  expect(await sounds()).toEqual({ started: 3, connected: 1 })
  await page.clock.runFor(5000)
  await say(['moss', 'Not yet', toViewer])
  expect(await sounds()).toEqual({ started: 3, connected: 1 })
})

const busy = (say: (...lines: Line[]) => Promise<void>) => say(...Array.from({ length: 300 }, (_, i): Line => ['pine', 'Line ' + (i + 1)]))
const mentions = async (page: Page) => {
  await button(page, 'More chat tools').click()
  await button(page, 'Your mentions').click()
}

test('mentions stay findable after they left the chat, without what a moderator removed', async ({ page }) => {
  await choose(page, { chat: { pinned: true, highlight: 'third' } })
  const { log, say, push } = await room(page)
  const texts = log.locator('.chat-text')
  const pin = page.getByLabel('Pinned', { exact: true })
  await say(['wave', 'First @viewer'], ['moss', 'Second', toViewer], ['fern', 'Third @viewer', ';badges=moderator/1'])
  await expect(pin).toBeVisible()
  await busy(say)
  await expect(texts).toHaveCount(300)
  await expect(log).not.toContainText('Third')
  await expect(pin).toHaveCount(0)
  await button(page, 'Recent chatters').click()
  await expect(page.getByRole('dialog').locator('.chat-name')).toHaveText(['pine'])
  await button(page, 'Moderators').click()
  await expect(page.getByRole('dialog').getByText('No matches')).toBeVisible()
  await mentions(page)
  await expect(texts).toHaveText(['First @viewer', 'Second', 'Third @viewer'])
  push('@target-msg-id=Firstviewer :tmi.twitch.tv CLEARMSG #lake :First @viewer')
  await expect(texts).toHaveText(['Second', 'Third @viewer'])
  await log.getByRole('button', { name: 'fern', exact: true }).click()
  await button(page, 'Mute here').click()
  await expect(texts).toHaveText(['Second'])

  // Twitch's earlier messages come into a full chat. Until the account is read again, nobody is known.
  await page.evaluate(() => { Reflect.get(window, 'accountOptions').recent = 'Hi @viewer, long ago' })
  await settings(page, 'Anonymous chat')
  await expect(texts).toHaveCount(300)
  await say(['pine', 'Nobody is signed in'])
  await settings(page, 'Anonymous chat')
  await button(page, 'Mentions and replies').click()
  await expect(texts).toHaveText(['Hi @viewer, long ago', 'Second'])
})

test('the last 50 mentions stay until the viewer leaves the room, and nowhere else', async ({ page }) => {
  const { log, say } = await room(page)
  const texts = log.locator('.chat-text')
  // A blocked person’s mentions do not count.
  await say(...Array.from({ length: 60 }, (_, i): Line[] => [['cedar', `Again ${i + 1} @viewer`], ['wave', `Call ${i + 1} @viewer`]]).flat())
  await busy(say)
  await mentions(page)
  await expect(texts).toHaveText(Array.from({ length: 50 }, (_, i) => `Call ${i + 11} @viewer`))
  expect(JSON.stringify(await stored(page))).not.toMatch(/Call|wave/)
  await page.goto('/#/live/studio')
  await expect(page.getByRole('searchbox', { name: 'Search messages' })).toHaveCount(0)
  await page.goto('/#/live/lake')
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  await mentions(page)
  await expect(page.getByText('No matching messages')).toBeVisible()
})

for (const dir of ['build', 'dist']) {
  test('the title ' + (dir === 'build' ? 'counts the mentions while the tab is hidden' : 'stays as it is inside FKN'), async ({ page }) => {
    const { say } = await room(page, dir)
    const show = (hidden: boolean) => page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    const counted = (count: number) => (dir === 'build' ? `(${count}) ` : '') + 'lake · Tally'
    const cdp = await page.context().newCDPSession(page)
    const listeners = async () => {
      const { result } = await cdp.send('Runtime.evaluate', { expression: 'document' })
      const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId! })
      return listeners.filter(({ type }) => type === 'visibilitychange').length
    }
    await say(['wave', 'Seen @viewer'])
    await expect(page).toHaveTitle('lake · Tally')
    await show(true)
    await say(['wave', 'One @viewer'], ['cedar', '@viewer from a blocked one'], ['pine', 'For all'])
    await expect(page).toHaveTitle(counted(1))
    // Whatever waits for the viewer's return holds the messages of its moment, so there must not be one more with each mention.
    const before = await listeners()
    for (const count of [2, 3, 4, 5]) {
      await say(['wave', 'Number ' + count, toViewer])
      await expect(page).toHaveTitle(counted(count))
    }
    expect(await listeners()).toBeLessThan(before + 4)
    await show(false)
    await expect(page).toHaveTitle('lake · Tally')
    await show(true)
    await say(['wave', 'Once more @viewer'])
    await expect(page).toHaveTitle(counted(1))
  })
}
