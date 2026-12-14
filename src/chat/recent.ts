import type { Frame } from '@fkn/lib'
import { batch } from '../card-fields'
import { readBytes } from '../player/request'
import { earlierMessage, type ChatBadge, type ChatMessage } from './irc'
import { delay } from '../delay'

const options = { reason: 'Show earlier messages from this chat', timeout: 1000 }
const toHex = (value: number) => value.toString(16).padStart(2, '0')

/** Accept Twitch inline hex or rgb/rgba color values, ignoring other properties such as background-color. */
export const parseColor = (style: string | null): string => {
  const value = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(style ?? '')?.[1]?.trim()
  if (!value) return ''
  if (/^#[\da-f]{6}$/i.test(value)) return value.toLowerCase()
  if (/^#[\da-f]{3}$/i.test(value)) {
    return '#' + value.slice(1).toLowerCase().replace(/./g, char => char + char)
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*(?:,\s*|\s+)(\d{1,3})\s*(?:,\s*|\s+)(\d{1,3})(?:\s*(?:,|\/)\s*(\d+(?:\.\d+)?|\.\d+)(%?))?\s*\)$/i.exec(value)
  if (!rgb) return ''
  const channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] as const
  if (channels.some(channel => channel > 255)) return ''
  if (rgb[4] !== undefined) {
    const alpha = Number(rgb[4]) / (rgb[5] ? 100 : 1)
    if (!(alpha > 0)) return ''
  }
  return '#' + channels.map(toHex).join('')
}

/** Validate Twitch chat badge artwork from the public Twitch badge CDN and request the 2x asset. */
export const parseDomBadge = (src: string | null, alt: string | null): ChatBadge | undefined => {
  const url = src ? URL.parse(src.trim()) : null
  if (!url || url.origin !== 'https://static-cdn.jtvnw.net' || url.username || url.password || url.search || url.hash) return
  const match = /^\/badges\/v1\/([\w-]{1,80})\/([123])$/.exec(url.pathname)
  if (!match) return
  const version = match[2] === '1' ? '2' : match[2]!
  const title = (alt ?? '').trim().replace(/\s+badge$/i, '').trim().slice(0, 100)
  return {
    set: 'twitch:' + match[1]!,
    version,
    url: url.origin + '/badges/v1/' + match[1]! + '/' + version,
    ...(title ? { title } : {}),
  }
}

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
    const author = line.locator('[data-a-target="chat-message-username"]')
    const badgeImgs = line.locator('img.chat-badge, [data-a-target="chat-badge"] img')
    const [bodyCount, authorCount, badgeCount] = await Promise.all([
      body.count(options),
      author.count(options).catch(() => 0),
      badgeImgs.count(options).catch(() => 0),
    ])
    if (bodyCount !== 1) return
    const [rawText, [rawName, style], rawBadges] = await Promise.all([
      body.first().textContent(options),
      authorCount === 1
        ? Promise.all([
          author.first().textContent(options).catch(() => ''),
          author.first().getAttribute('style', options).catch(() => null),
        ])
        : Promise.resolve(['', null] as const),
      Promise.all(
        Array.from({ length: Math.min(badgeCount, 6) }, (_, pos) => {
          const img = badgeImgs.nth(pos)
          return Promise.all([
            img.getAttribute('src', options).catch(() => null),
            img.getAttribute('alt', options).catch(() => null),
          ])
        }),
      ),
    ])
    const text = rawText.trim()
    if (!text || text.length > 1200 || await line.getAttribute('data-a-user', options) !== user) return
    const displayName = rawName.trim().slice(0, 64) || user
    const color = parseColor(style)
    const badges: ChatBadge[] = []
    for (const [src, alt] of rawBadges) {
      const badge = parseDomBadge(src, alt)
      if (badge && !badges.some(item => item.set === badge.set)) badges.push(badge)
    }
    return {
      id: 'twitch:' + index, login: user.toLowerCase(), displayName, userId: '', text,
      color, emotes: [], ...(badges.length ? { badges } : {}), first: false,
    }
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
