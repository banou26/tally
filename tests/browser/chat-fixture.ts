import { expect, type Page } from '@playwright/test'
import { serve, slowEnd } from './fixture'

/** Select a single button by its full accessible name. */
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

/** Observe only simulated mutations. Read requests use the same fixture. */
export const writes = (page: Page) => page.evaluate(() => Reflect.get(window, 'chatOperations')
  .filter((item: { write: boolean }) => item.write))

/** Open a signed-in fictional room with a local IRC feed and two visible chatters. */
export const open = async (page: Page, options: { mod?: boolean, cheer?: boolean, slow?: number, restrictions?: string[], blocked?: string[] } = {}, dir = 'dist') => {
  await serve(page, dir)
  await slowEnd(page)
  await page.addInitScript(options => {
    Object.assign(window, {
      fixtureReturning: true, fixtureFollows: { lake: 'off' }, channelPage: true, accountOptions: { chat: options },
    })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => Reflect.set(window, 'copied', text) } })
  }, options)
  let push: (line: string) => void
  let close: () => Promise<void>
  let answered: (() => void) | undefined
  let joined = 0
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, socket => {
    push = line => socket.send(line + '\r\n')
    close = () => socket.close()
    socket.onMessage(command => {
      if (String(command).startsWith('PONG')) answered?.()
      if (String(command).startsWith('NICK')) push(':tmi.twitch.tv 001 guest :ready')
      if (String(command).startsWith('JOIN')) {
        joined++
        const channel = String(command).split('#')[1]?.trim() ?? 'lake'
        push('@room-id=' + (channel === 'studio' ? '2' : '1') + ';slow=' + (options.slow ?? 0) + ' :tmi.twitch.tv ROOMSTATE #' + channel)
      }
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
  /** Lose the connection, and wait until Tally is in the room again. */
  const drop = async () => {
    const before = joined
    await close()
    await expect.poll(() => joined).toBe(before + 1)
  }
  /** Tally has read everything that was pushed before. */
  const arrived = () => new Promise<void>(resolve => {
    answered = resolve
    push('PING :fixture')
  })
  return { draft, log, push: (line: string) => push(line), arrived, drop, joins: () => joined }
}
