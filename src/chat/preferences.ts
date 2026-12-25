import type { ChatMessage } from './irc'
import { isBotMessage, parseUserList } from './filters'

/** Keep deleted text, pinned messages, audio and optional filters off until requested. */
export const defaults = {
  left: false,
  fullscreenChat: false,
  reverse: false,
  stripes: false,
  timestamps: true,
  sync: true,
  mentions: true,
  fontSize: 14,
  columnWidth: 0,
  pauseHover: false,
  readable: true,
  first: false,
  restore: false,
  sound: false,
  mentionSound: false,
  pinned: false,
  highlight: '',
  blocked: '',
  trackedUsers: '',
  hideBots: false,
  hideShared: false,
  hideCommands: false,
  hideActions: false,
  groupConsecutive: false,
  hideBadges: false,
  hideEmotes: false,
  roleStyle: false,
  theater: false,
  autoTheater: false,
  autoModView: false,
  autoClaim: true,
  clickVideo: true,
  liveDuringBreaks: true,
  raids: true,
  anonymous: false,
  guestHistory: false,
}

/** Chat and player choices for this viewer. Keyword lists use commas between literal phrases. */
export type Preferences = typeof defaults

const matchesPhrases = (message: ChatMessage, phrases: string) => {
  const text = message.text.toLowerCase()
  const system = message.notice?.systemMessage.toLowerCase() ?? ''
  return phrases.toLowerCase().split(',').some(phrase => {
    const term = phrase.trim()
    return term && (text.includes(term) || system.includes(term))
  })
}

/** Check whether a chatter login is in the viewer's tracked users list. */
export const isTracked = (login: string, prefs: Preferences): boolean =>
  Boolean(login && parseUserList(prefs.trackedUsers).has(login.toLowerCase()))

/** Match explicit blocked-phrase rules only, independent of toggleable display filters. */
export const isBlocked = (message: ChatMessage, prefs: Preferences): boolean =>
  Boolean(prefs.blocked && matchesPhrases(message, prefs.blocked))

/** Match toggleable anti-spam and display filters (bots, commands, /me actions). */
export const isFilteredOut = (message: ChatMessage, prefs: Preferences): boolean =>
  Boolean(
    (prefs.hideShared && message.shared) ||
    (prefs.hideBots && isBotMessage(message)) ||
    (prefs.hideCommands && !message.notice && message.text.trimStart().startsWith('!')) ||
    (prefs.hideActions && message.action),
  )

/** A block or filter also prevents a mention or first message from triggering an alert. */
export const classify = (message: ChatMessage, prefs: Preferences): 'hidden' | 'highlight' | 'normal' => {
  if (isBlocked(message, prefs) || isFilteredOut(message, prefs)) return 'hidden'
  if ((prefs.first && message.first) || (prefs.highlight && matchesPhrases(message, prefs.highlight))) return 'highlight'
  return 'normal'
}

const linear = (byte: number) => {
  const value = byte / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

const luminance = (r: number, g: number, b: number) =>
  linear(r) * 0.2126 + linear(g) * 0.7152 + linear(b) * 0.0722

// The lightest row is the highlight, #bf94ff24 composited over #18181b.
const minimum = 4.5 * (luminance(48, 42, 59) + 0.05) - 0.05

/** Accept Twitch RGB colors only. In readable mode, lift dark colors to 4.5:1 on every chat row. */
export const nameColor = (color: string, readable: boolean): string => {
  if (!/^#[\da-f]{6}$/i.test(color)) return '#d7dbe1'
  if (!readable) return color
  const rgb = parseInt(color.slice(1), 16)
  const r = rgb >> 16
  const g = (rgb >> 8) & 255
  const b = rgb & 255
  if (luminance(r, g, b) >= minimum) return color
  for (let step = 1; step <= 6; step++) {
    const lift = (byte: number) => Math.round(byte + (255 - byte) * step / 10)
    const shade = [lift(r), lift(g), lift(b)] as const
    if (luminance(...shade) >= minimum) return '#' + shade.map(n => n.toString(16).padStart(2, '0')).join('')
  }
  return '#ffffff'
}
