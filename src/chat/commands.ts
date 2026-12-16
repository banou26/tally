import type { ChatViewer } from './account'
import type { Row } from './history'
import { announcementColors, type ChatNoticeColor } from './irc'
import { canDelete } from './submit'

/** The role is from a fixed command, never the text of a search. */
export type RoleList = 'moderators' | 'vips'

/** Only the editable fields of an existing moderator tool. A shortcut cannot authorize a change. */
export type ModerationDraft = {
  kind: 'warn' | 'timeout' | 'ban' | 'unban' | 'slow' | 'followers' | 'emotes' | 'announce' | 'pin' | 'shoutout'
  target?: string
  text?: string
  color?: ChatNoticeColor
  duration?: number
}

/** A command can open a panel or select a visible message. Only /me goes to the send path. */
export type ChatSelection =
  | { kind: 'identity' | 'rules' | 'chatters' | 'people' | RoleList | 'help' | 'rewards' | 'cheer', id?: never }
  | { kind: 'viewer', login: string, id?: string, listing?: boolean }
  | { kind: 'delete', id: string }
  | { kind: 'moderation', id?: string, initial?: ModerationDraft }

const local = {
  '/help': 'Chat commands', '/search': 'Find text or from:name', '/user': 'Open a recent viewer card',
  '/rules': 'Channel rules', '/chatters': 'Recent chatters', '/mods': 'Moderators', '/vips': 'VIPs',
}
const signed = {
  '/mentions': 'Find mentions and replies to you',
  '/me': 'Send an action', '/color': 'Chat color', '/identity': 'Chat identity', '/points': 'Channel rewards',
  '/cheer': 'Cheer with Bits', '/delete': 'Review a message ID',
}
const announcements = new Map(announcementColors.map(color =>
  [color === 'primary' ? '/announce' : '/announce' + color, color]))
const moderation = {
  '/mod': 'Moderation', '/warn': 'Name and reason', '/timeout': 'Name, duration and reason',
  '/untimeout': 'End a timeout', '/ban': 'Name and optional reason', '/unban': 'Lift a ban',
  '/pin': 'Review a message ID', '/shoutout': 'Channel to recommend',
  ...Object.fromEntries([...announcements.keys()].map(name => [name, 'Announcement text'])),
  '/slow': 'Seconds between messages', '/slowoff': 'Turn off slow mode',
  '/followers': 'Minutes following', '/followersoff': 'End followers only',
  '/emoteonly': 'Emotes only', '/emoteonlyoff': 'End emotes only',
}
const panels = {
  '/help': 'help', '/rules': 'rules', '/chatters': 'chatters', '/mods': 'moderators', '/vips': 'vips',
  '/color': 'identity', '/identity': 'identity', '/points': 'rewards', '/cheer': 'cheer', '/mod': 'moderation',
} as const

/** Help and completion share the same commands for the current viewer. */
export const chatCommands = (connected: boolean, mod = false) =>
  Object.entries({ ...local, ...(connected && signed), ...(connected && mod && moderation) })

const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 }
const seconds = (value: string) => {
  const match = /^(\d+)([smhdw]?)$/i.exec(value)
  if (!match) return NaN
  return Number(match[1]) * units[match[2]?.toLowerCase() || 's']!
}

const preset = (name: string, args: string): ModerationDraft | undefined => {
  const color = announcements.get(name)
  if (color) return args ? { kind: 'announce', text: args, color } : undefined
  switch (name) {
    case '/slow': {
      const n = seconds(args || '30')
      if (n >= 3 && n <= 120) return { kind: 'slow', duration: n }
      return
    }
    case '/followers': {
      const n = /^\d*$/.test(args) ? Number(args) : seconds(args) / 60
      if (Number.isInteger(n) && n >= 0 && n <= 129600) return { kind: 'followers', duration: n }
      return
    }
    case '/slowoff': return args ? undefined : { kind: 'slow', duration: 0 }
    case '/followersoff': return args ? undefined : { kind: 'followers', duration: -1 }
    case '/emoteonly':
    case '/emoteonlyoff': return args ? undefined : { kind: 'emotes', duration: name === '/emoteonly' ? 1 : 0 }
  }
  const match = /^@?([a-z0-9_]{1,25})(?:\s+(.+))?$/i.exec(args)
  if (!match) return
  const target = match[1]!.toLowerCase()
  const text = match[2] ?? ''
  if (name === '/shoutout' && !text) return { kind: 'shoutout', target }
  if (name === '/warn' && text) return { kind: 'warn', target, text }
  if (name === '/ban') return { kind: 'ban', target, text }
  if ((name === '/unban' || name === '/untimeout') && !text) return { kind: 'unban', target }
  if (name === '/timeout') {
    const parts = /^(\S+)(?:\s+(.+))?$/.exec(text)
    const duration = seconds(parts?.[1] ?? '600')
    if (duration >= 1 && duration <= 1_209_600) return { kind: 'timeout', target, duration, text: parts?.[2] ?? '' }
  }
}

/** Resolve local commands against visible chat. Keep invalid or unavailable commands in the draft. */
export const selectChatCommand = (message: string, rows: Row[], connected: boolean, viewer?: ChatViewer): ChatSelection | string => {
  const name = message.split(/\s/, 1)[0]!.toLowerCase()
  const args = message.slice(name.length).trim()
  if (!connected && (Object.hasOwn(signed, name) || Object.hasOwn(moderation, name))) return 'Sign in to chat.'
  if (Object.hasOwn(moderation, name) && !viewer?.mod) return 'Moderator access required.'
  if (Object.hasOwn(panels, name)) {
    if (args) return 'Try ' + name + ' without arguments.'
    return { kind: panels[name as keyof typeof panels] }
  }
  if (name === '/user') {
    const login = args.replace(/^@/, '').toLowerCase()
    const row = rows.findLast(row => !row.removed && row.login === login)
    return row && /^[a-z0-9_]{1,25}$/.test(login) ? { kind: 'viewer', login, id: row.id } : 'No recent chatter by that name.'
  }
  if (name === '/delete' || name === '/pin') {
    const row = rows.find(row => row.id === args && !row.removed && !row.shared && !row.notice)
    if (!viewer || !row || (name === '/delete' && !canDelete(viewer, row))) return 'Message unavailable.'
    return name === '/delete' ? { kind: 'delete', id: row.id } : { kind: 'moderation', id: row.id, initial: { kind: 'pin' } }
  }
  if (Object.hasOwn(moderation, name)) {
    const initial = preset(name, args)
    if (!initial) return 'Check the command. Try /help.'
    if (initial.kind === 'shoutout') return { kind: 'moderation', initial }
    const row = initial.target && rows.findLast(row => row.login === initial.target && !row.shared && !row.notice && !row.removed)
    return { kind: 'moderation', initial, id: row ? row.id : undefined }
  }
  return 'Unknown command. Try /help.'
}
