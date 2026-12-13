import type { Frame } from '@fkn/lib'
import { batch } from '../card-fields'
import { readBytes } from '../player/request'
import { earlierMessage, type ChatMessage } from './irc'
import { delay } from '../delay'

const options = { reason: 'Show earlier messages from this chat', timeout: 1000 }

/** Read only the public message list on the same Twitch page used for balances. */
export const twitchHistory = async (frame: Frame, signal: AbortSignal) => {
  const messages = frame.locator('[role="log"] [data-a-target="chat-line-message"][data-a-user]')
  let count = await messages.count(options)
  if (!count && await frame.locator('[role="log"]').count(options)) {
    for (let i = 0; !count && i < 5; i++) {
      await delay(200, signal)
      count = await messages.count(options)
    }
  }
  if (!count) return []
  const { rows } = await batch<ChatMessage>(messages, signal, async (line, index) => {
    const user = await line.getAttribute('data-a-user', options)
    if (!user || !/^\w{1,25}$/.test(user)) return
    const body = line.locator('[data-a-target="chat-line-message-body"]')
    if (await body.count(options) !== 1) return
    const text = (await body.first().textContent(options)).trim()
    if (!text || text.length > 1200 || await line.getAttribute('data-a-user', options) !== user) return
    return { id: 'twitch:' + index, login: user.toLowerCase(), displayName: user, userId: '', text,
      color: '', emotes: [], first: false }
  }, Math.max(0, count - 25), 25)
  return rows
}

/** Guests can explicitly opt in to a public IRC history service. No viewer identity travels with the request. */
export const guestHistory = async (login: string, cancel: AbortSignal) => {
  if (!/^[a-z0-9_]{1,25}$/.test(login)) return []
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(5500)])
  const response = await fetch('https://recent-messages.robotty.de/api/v2/recent-messages/' + login +
    '?limit=50&hide_moderated_messages=true&hide_moderation_messages=true', {
    signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    return []
  }
  const bytes = await readBytes(new Response(response.body), signal, 512 * 1024)
  const { messages } = JSON.parse(new TextDecoder().decode(bytes))
  if (!Array.isArray(messages)) return []
  return messages.slice(-50).flatMap(line => earlierMessage(line, login) ?? [])
}
