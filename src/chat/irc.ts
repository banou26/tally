/** Native emote spans use text.slice(start, end), including after emoji. */
export type TwitchEmote = { id: string, start: number, end: number }
/** The exact GIF URL and its caption span from Twitch's IRC gifs tag. */
export type ChatGif = { url: string, start: number, end: number }

/** A Twitch badge set and version. Only the separate badge-info tag supplies subscriber tenure. */
export type ChatBadge = { set: string, version: string, months?: number, url?: string, title?: string }

/** Twitch subscription, gift, raid and announcement metadata carried on USERNOTICE events. */
export type ChatNoticeKind = 'sub' | 'resub' | 'subgift' | 'submysterygift' | 'raid' | 'announcement' | 'other'
/** The announcement editor and incoming notices use the same color names. */
export const announcementColors = ['primary', 'blue', 'green', 'orange', 'purple'] as const
export type ChatNoticeColor = typeof announcementColors[number]
export type ChatNotice = {
  kind: ChatNoticeKind
  msgId: string
  systemMessage: string
  color?: ChatNoticeColor
  months?: number
  giftCount?: number
  viewers?: number
  recipient?: string
}

/** A message in the current room. Untagged names and colors fall back to login and an empty string. */
export type ChatMessage = {
  id: string
  login: string
  userId: string
  displayName: string
  color: string
  first: boolean
  text: string
  emotes: TwitchEmote[]
  gifs?: ChatGif[]
  badges?: ChatBadge[]
  sentAt?: number
  replyTo?: string
  replyRoot?: string
  replyUserId?: string
  action?: boolean
  bits?: number
  shared?: boolean
  reward?: 'highlight' | 'redemption'
  notice?: ChatNotice
}

/** ROOMSTATE updates contain only changed settings. Followers use minutes (-1 off, 0 immediate), slow mode seconds. */
export type ChatModes = { followers?: number, slow?: number, subscribers?: boolean, emotes?: boolean, unique?: boolean }

/** A clear without a viewer applies to the whole room. A deletion can arrive before its message. */
export type ChatEvent =
  | { type: 'status', status: 'connecting' | 'joined' | 'reconnecting' | 'unavailable' }
  | { type: 'room', id: string }
  | { type: 'modes', changes: ChatModes }
  | { type: 'message', message: ChatMessage }
  | { type: 'delete', id: string, login?: string }
  | { type: 'clear', login?: string, userId?: string }
  | { type: 'notice', text: string }

type ChatSocket = Pick<WebSocket, 'readyState' | 'close' | 'send' | 'addEventListener'>
type Tags = Record<string, string>
const loginPattern = /^[a-z0-9_]{1,25}$/i
const escapes: Tags = { s: ' ', ':': ';', r: '\r', n: '\n' }
const idleMs = 60_000
const timeoutMs = 12_000

const parseLine = (line: string) => {
  const match = /^(?:@([^ ]+) )?(?::([^ ]+) )?(\w+)(?: ([^ :]+))?(?: [^:]*)?(?::(.*))?$/.exec(line)
  if (!match) return
  const [, raw, prefix, command, target, text = ''] = match
  const tags: Tags = Object.create(null)
  for (const tag of raw?.split(';') ?? []) {
    const pivot = tag.indexOf('=')
    if (pivot > 0) tags[tag.slice(0, pivot)] = tag.slice(pivot + 1).replace(/\\(.)/g, (_, char) => escapes[char] ?? char)
  }
  return { tags, login: prefix?.split('!')[0]?.toLowerCase(), command, target, text }
}

const modeChanges = (tags: Tags) => {
  const changes: ChatModes = {}
  const followers = tags['followers-only']
  if (followers === '-1' || (followers && /^\d+$/.test(followers) && Number.isSafeInteger(Number(followers)))) {
    changes.followers = Number(followers)
  }
  if (tags.slow && /^\d+$/.test(tags.slow) && Number.isSafeInteger(Number(tags.slow))) changes.slow = Number(tags.slow)
  for (const [tag, key] of [['subs-only', 'subscribers'], ['emote-only', 'emotes'], ['r9k', 'unique']] as const) {
    if (tags[tag] === '0' || tags[tag] === '1') changes[key] = tags[tag] === '1'
  }
  return changes
}

// IRC counts Unicode code points and includes both ends of each span.
const textOffsets = (text: string) => {
  const offsets = [0]
  for (const char of text) offsets.push(offsets.at(-1)! + char.length)
  return offsets
}

const parseEmotes = (text: string, value?: string) => {
  const spans: TwitchEmote[] = []
  if (!value) return spans
  const offsets = textOffsets(text)
  for (const item of value.split('/')) {
    const [id, positions] = item.split(':')
    if (!id || !/^[\w-]+$/.test(id) || !positions) continue
    for (const position of positions.split(',')) {
      const range = /^(\d+)-(\d+)$/.exec(position)
      if (!range) continue
      const start = offsets[Number(range[1])]
      const end = offsets[Number(range[2]) + 1]
      if (start !== undefined && end !== undefined && end > start) spans.push({ id, start, end })
    }
  }
  return spans.sort((a, b) => a.start - b.start)
}

const parseGifs = (text: string, tag: string) => {
  const offsets = textOffsets(text)
  const gifs: ChatGif[] = []
  // Twitch requires the complete URL, including the provider's query string.
  // Captions and links pasted by a chatter never supply an image URL.
  for (const item of tag.split(',', 8)) {
    const match = /^(\d+)-(\d+)\|([a-zA-Z0-9]{1,64})\|(https:\/\/media[0-4]?\.giphy\.com\/media\/(?:v1\.[\w.=-]+\/)?\3\/[a-zA-Z0-9_-]+\.gif(?:\?[^\s|#\\]*)?)$/.exec(item)
    if (!match || match[4]!.length > 2048) continue
    const start = offsets[Number(match[1])]
    const end = offsets[Number(match[2]) + 1]
    if (start == null || end == null || start < (gifs.at(-1)?.end ?? 0) || start >= end ||
      !/^\[[^\r\n\]]+\]$/.test(text.slice(start, end))) continue
    gifs.push({ start, end, url: match[4]! })
  }
  return gifs.length ? gifs : undefined
}

const parseBadges = (tags: Tags) => {
  const badges: ChatBadge[] = []
  const has = (set: string) => badges.some(badge => badge.set === set)
  for (const item of tags.badges?.split(',') ?? []) {
    const match = /^([\w-]{1,80})\/([\w-]{1,80})$/.exec(item)
    if (!match || has(match[1]!)) continue
    const badge: ChatBadge = { set: match[1]!, version: match[2]! }
    if (badge.set === 'subscriber' || badge.set === 'founder') {
      const info = /(?:^|,)(?:subscriber|founder)\/(\d{1,4})(?:,|$)/.exec(tags['badge-info'] ?? '')
      if (info) badge.months = Number(info[1])
    }
    badges.push(badge)
    if (badges.length === 6) break
  }
  if (tags.mod === '1' && !has('moderator') && !has('broadcaster')) badges.unshift({ set: 'moderator', version: '1' })
  if (tags.subscriber === '1' && !has('founder') && !has('subscriber')) badges.push({ set: 'subscriber', version: '0' })
  return badges.length ? badges : undefined
}

const noticeKinds: Record<string, ChatNoticeKind> = {
  sub: 'sub',
  resub: 'resub',
  subgift: 'subgift',
  anonsubgift: 'subgift',
  giftpaidupgrade: 'subgift',
  anongiftpaidupgrade: 'subgift',
  primepaidupgrade: 'subgift',
  communitypayforward: 'subgift',
  standardpayforward: 'subgift',
  submysterygift: 'submysterygift',
  raid: 'raid',
  announcement: 'announcement',
}

const parseCount = (value?: string) =>
  value && /^[1-9]\d{0,7}$/.test(value) ? Number(value) : undefined

const parseNotice = (tags: Tags): ChatNotice | undefined => {
  const msgId = (tags['msg-id'] === 'sharedchatnotice' ? tags['source-msg-id'] : tags['msg-id'])?.trim() || ''
  const kind: ChatNoticeKind = Object.hasOwn(noticeKinds, msgId) ? noticeKinds[msgId]! : 'other'
  const rawSystem = (tags['system-msg'] ?? '').trim().slice(0, 400)
  const systemMessage = !rawSystem && kind === 'announcement' ? 'Announcement' : rawSystem
  if (!msgId && !systemMessage) return
  const months = parseCount(tags['msg-param-cumulative-months'] ?? tags['msg-param-months'])
  const giftCount = parseCount(tags['msg-param-mass-gift-count'])
  const viewers = parseCount(tags['msg-param-viewerCount'] ?? tags['msg-param-viewer-count'])
  const recipient = (tags['msg-param-recipient-display-name'] || tags['msg-param-recipient-user-name'] || '').trim().slice(0, 64) || undefined
  const rawColor = kind === 'announcement' ? tags['msg-param-color']?.trim().toLowerCase() as ChatNoticeColor | undefined : undefined
  const color = rawColor && announcementColors.includes(rawColor) ? rawColor : undefined
  return {
    kind,
    msgId,
    systemMessage,
    ...(color ? { color } : {}),
    ...(months ? { months } : {}),
    ...(giftCount ? { giftCount } : {}),
    ...(viewers ? { viewers } : {}),
    ...(recipient ? { recipient } : {}),
  }
}

const baseMessage = (id: string, login: string, displayName: string, text: string, tags: Tags): ChatMessage => ({
  id,
  login,
  userId: tags['user-id'] ?? '',
  displayName,
  color: /^#[0-9a-f]{6}$/i.test(tags.color ?? '') ? tags.color! : '',
  first: false,
  text,
  emotes: parseEmotes(text, tags.emotes),
  ...(tags.gifs && { gifs: parseGifs(text, tags.gifs) }),
  badges: parseBadges(tags),
  ...(/^\d{1,20}$/.test(tags['source-room-id'] ?? '') && tags['source-room-id'] !== tags['room-id'] && { shared: true }),
  ...(tags['msg-id'] === 'highlighted-message' ? { reward: 'highlight' as const }
    : /^[\w-]{1,128}$/.test(tags['custom-reward-id'] ?? '') && { reward: 'redemption' as const }),
  sentAt: /^\d{13}$/.test(tags['tmi-sent-ts'] ?? '') ? Number(tags['tmi-sent-ts']) : undefined,
})

const chatMessage = (id: string, login: string, text: string, tags: Tags): ChatMessage => {
  const action = text.startsWith('\x01ACTION ') && text.endsWith('\x01')
  const messageText = action ? text.slice(8, -1) : text
  const bits = parseCount(tags.bits)
  const replyTo = /^[\w-]{1,128}$/.test(tags['reply-parent-msg-id'] ?? '') ? tags['reply-parent-msg-id'] : undefined
  const root = tags['reply-thread-parent-msg-id']
  const user = tags['reply-parent-user-id']
  return {
    ...baseMessage(id, login, tags['display-name'] || login, messageText, tags),
    first: tags['first-msg'] === '1',
    replyTo,
    ...(replyTo && root && /^[\w-]{1,128}$/.test(root) && { replyRoot: root }),
    ...(replyTo && user && /^[1-9]\d{0,19}$/.test(user) && { replyUserId: user }),
    ...(action ? { action: true } : {}),
    ...(bits ? { bits } : {}),
  }
}

const userNoticeMessage = (id: string, text: string, tags: Tags): ChatMessage | undefined => {
  const notice = parseNotice(tags)
  if (!notice || (!notice.systemMessage && !text)) return
  const rawLogin = (tags.login ?? '').toLowerCase()
  const login = loginPattern.test(rawLogin) ? rawLogin : ''
  return {
    ...baseMessage(id, login, tags['display-name'] || login || 'Twitch', text, tags),
    notice,
  }
}

/** Historical lines are data only. Never feed them to the live socket's command handler. */
export const earlierMessage = (line: unknown, channel: string) => {
  if (typeof line !== 'string' || line.length > 8192 || /[\r\n]/.test(line)) return
  const item = parseLine(line)
  if (!item || item.target !== '#' + channel || (item.command !== 'PRIVMSG' && item.command !== 'USERNOTICE')) return
  const { command, tags, login, text } = item
  if (!tags.id || !/^[\w-]{1,128}$/.test(tags.id) || tags['rm-deleted'] === '1' || text.length > 1200) return
  if (command === 'USERNOTICE') return userNoticeMessage(tags.id, text, tags)
  if (!login || !loginPattern.test(login) || !text) return
  return chatMessage(tags.id, login, text, tags)
}

/** Read the public room without account data. Writes never go through this guest socket. */
export const joinChat = (
  channel: string,
  onEvent: (event: ChatEvent) => void,
  socketFactory: (url: string) => ChatSocket = url => new WebSocket(url),
) => {
  const room = '#' + channel.toLowerCase()
  const nick = 'justinfan' + Math.floor(Math.random() * 90_000 + 10_000)
  let socket: ChatSocket | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let retries = 0
  let joined = false
  // Unknown while the server still owes the answer to a PING.
  let lastInput: number | undefined
  const seen = new Set<string>()

  // IRC may deliver a deletion first or replay a message after reconnecting.
  const remember = (id: string) => {
    seen.add(id)
    if (seen.size > 500) seen.delete(seen.values().next().value!)
  }

  const disconnect = () => {
    clearTimeout(timer)
    timer = undefined
    const old = socket
    socket = undefined
    joined = false
    old?.close()
  }

  const unavailable = () => {
    disconnect()
    onEvent({ type: 'status', status: 'unavailable' })
  }

  // After three tries the viewer can press for the next one. It comes by itself all the same, once a minute at the least.
  const reconnect = () => {
    disconnect()
    timer = setTimeout(connect, Math.min(60_000, 1_000 * 2 ** retries))
    onEvent({ type: 'status', status: retries++ < 3 ? 'reconnecting' : 'unavailable' })
  }

  // A half-open socket can stay OPEN forever. Only probe quiet rooms, without arming a timer per message.
  const heartbeat = () => {
    if (!joined || lastInput === undefined) return
    const wait = idleMs - (performance.now() - lastInput)
    if (wait > 0) {
      timer = setTimeout(heartbeat, Math.ceil(wait))
      return
    }
    probe()
  }
  const probe = () => {
    lastInput = undefined
    timer = setTimeout(() => lastInput === undefined ? reconnect() : heartbeat(), timeoutMs)
    socket?.send('PING\r\n')
  }

  const receive = (current: ChatSocket, line: string) => {
    const parsed = parseLine(line)
    if (!parsed) return
    const { command, tags, target, login, text } = parsed
    if (command === 'PING') return current.send(`PONG :${text}\r\n`)
    if (command === 'RECONNECT') return reconnect()
    if (command === '001') return current.send(`JOIN ${room}\r\n`)
    if (command === 'NOTICE' && (target === '*' || target === room)) {
      onEvent({ type: 'notice', text })
      if (current !== socket) return
      if (target === '*' || !joined || tags['msg-id'] === 'msg_channel_suspended') unavailable()
      return
    }
    if (target !== room) return
    if (command === 'PART' && login === nick) return unavailable()
    if (command === 'ROOMSTATE' || (command === 'JOIN' && login === nick)) {
      if (!joined) {
        clearTimeout(timer)
        joined = true
        retries = 0
        timer = setTimeout(heartbeat, idleMs)
        onEvent({ type: 'status', status: 'joined' })
        if (current !== socket) return
      }
      if (tags['room-id']) onEvent({ type: 'room', id: tags['room-id'] })
      if (command === 'ROOMSTATE' && current === socket) {
        const changes = modeChanges(tags)
        if (Object.keys(changes).length) onEvent({ type: 'modes', changes })
      }
    }
    if (command === 'CLEARMSG' && tags['target-msg-id']) {
      remember(tags['target-msg-id'])
      onEvent({ type: 'delete', id: tags['target-msg-id'], login: tags.login?.toLowerCase() })
    }
    if (command === 'CLEARCHAT') {
      onEvent({ type: 'clear', login: text.toLowerCase() || undefined, userId: tags['target-user-id'] || undefined })
    }

    if (command === 'USERNOTICE') {
      const id = tags.id
      if (!id || seen.has(id) || text.length > 1200) return
      const message = userNoticeMessage(id, text, tags)
      if (!message) return
      remember(id)
      onEvent({ type: 'message', message })
      return
    }

    if (command !== 'PRIVMSG' || !login || !text) return
    const id = tags.id
    if (!id || seen.has(id)) return
    remember(id)
    onEvent({ type: 'message', message: chatMessage(id, login, text, tags) })
  }

  const connect = () => {
    try {
      socket = socketFactory('wss://irc-ws.chat.twitch.tv:443')
    } catch {
      return reconnect()
    }
    const current = socket
    timer = setTimeout(reconnect, timeoutMs)
    current.addEventListener('open', () => {
      if (current !== socket) return
      current.send('CAP REQ :twitch.tv/tags twitch.tv/commands\r\n')
      current.send(`NICK ${nick}\r\n`)
    })
    current.addEventListener('message', ({ data }) => {
      if (current !== socket || typeof data !== 'string' || !data) return
      lastInput = performance.now()
      for (const line of data.split(/\r?\n/)) {
        if (current !== socket) return
        if (line) receive(current, line)
      }
    })
    const dropped = () => {
      if (current === socket) reconnect()
    }
    current.addEventListener('close', dropped)
    current.addEventListener('error', dropped)
  }

  onEvent({ type: 'status', status: 'connecting' })
  if (!loginPattern.test(channel) || !loginPattern.test(nick)) unavailable()
  else connect()

  return {
    leave: () => {
      if (joined && socket?.readyState === 1) socket.send(`PART ${room}\r\n`)
      disconnect()
      seen.clear()
    },
    /** The network or the viewer is back. Try now, and ask a connection that looks open whether it still is. */
    hurry: () => {
      retries = Math.min(retries, 3)
      if (joined ? lastInput === undefined : socket || !timer) return
      clearTimeout(timer)
      if (joined) probe()
      else connect()
    },
  }
}
