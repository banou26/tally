/** Native emote spans use text.slice(start, end), including after emoji. */
export type TwitchEmote = { id: string, start: number, end: number }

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
}

/** A clear without a viewer applies to the whole room. A delete refers only to a previously received ID. */
export type ChatEvent =
  | { type: 'status', status: 'connecting' | 'joined' | 'reconnecting' | 'unavailable' }
  | { type: 'room', id: string }
  | { type: 'message', message: ChatMessage }
  | { type: 'delete', id: string }
  | { type: 'clear', login?: string, userId?: string }
  | { type: 'notice', text: string }

type ChatSocket = Pick<WebSocket, 'readyState' | 'close' | 'send' | 'addEventListener'>
type Tags = Record<string, string>
const loginPattern = /^[a-z0-9_]{1,25}$/i
const escapes: Tags = { s: ' ', ':': ';', r: '\r', n: '\n' }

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

const parseEmotes = (text: string, value?: string) => {
  const spans: TwitchEmote[] = []
  if (!value) return spans
  // IRC counts Unicode code points and includes both ends of each span.
  const offsets = [0]
  for (const char of text) offsets.push(offsets.at(-1)! + char.length)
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

/** Join one room as a guest or with a chat:read/chat:edit token. Send returns false if unsent. Leave cancels retries. */
export const joinChat = (
  channel: string,
  onEvent: (event: ChatEvent) => void,
  auth?: { login: string, token: string },
  socketFactory: (url: string) => ChatSocket = url => new WebSocket(url),
) => {
  const room = '#' + channel.toLowerCase()
  const nick = auth ? auth.login.toLowerCase() : 'justinfan' + Math.floor(Math.random() * 90_000 + 10_000)
  let socket: ChatSocket | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let retries = 0
  let joined = false
  let pending: { text: string, timeout: ReturnType<typeof setTimeout> } | undefined
  let viewerId = ''
  const seen = new Set<string>()

  const clearPending = () => {
    clearTimeout(pending?.timeout)
    pending = undefined
  }

  const disconnect = () => {
    clearTimeout(timer)
    const old = socket
    socket = undefined
    joined = false
    clearPending()
    old?.close()
  }

  const unavailable = () => {
    disconnect()
    onEvent({ type: 'status', status: 'unavailable' })
  }

  const reconnect = () => {
    if (retries >= 3) return unavailable()
    disconnect()
    timer = setTimeout(connect, 1_000 * 2 ** retries++)
    onEvent({ type: 'status', status: 'reconnecting' })
  }

  const receive = (current: ChatSocket, line: string) => {
    const parsed = parseLine(line)
    if (!parsed) return
    const { command, tags, target, login, text } = parsed
    if (command === 'PING') return current.send(`PONG :${text}\r\n`)
    if (command === 'RECONNECT') return reconnect()
    if (command === '001') return current.send(`JOIN ${room}\r\n`)
    if (command === 'GLOBALUSERSTATE') viewerId = tags['user-id'] ?? ''
    if (command === 'NOTICE' && (target === '*' || target === room)) {
      clearPending()
      onEvent({ type: 'notice', text })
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
        onEvent({ type: 'status', status: 'joined' })
      }
      if (tags['room-id']) onEvent({ type: 'room', id: tags['room-id'] })
    }
    if (command === 'CLEARMSG' && tags['target-msg-id']) onEvent({ type: 'delete', id: tags['target-msg-id'] })
    if (command === 'CLEARCHAT') {
      onEvent({ type: 'clear', login: text.toLowerCase() || undefined, userId: tags['target-user-id'] || undefined })
    }

    // Twitch acknowledges the sender with USERSTATE instead of echoing the PRIVMSG.
    const own = command === 'USERSTATE'
    if (!own && command !== 'PRIVMSG') return
    const author = own ? nick : login
    const id = tags.id
    if (!author || !id || seen.has(id)) return
    const body = own ? pending?.text : text
    if (!body) return
    if (own) clearPending()
    seen.add(id)
    if (seen.size > 500) seen.delete(seen.values().next().value!)
    const messageText = body.startsWith('\x01ACTION ') && body.endsWith('\x01') ? body.slice(8, -1) : body
    onEvent({
      type: 'message',
      message: {
        id,
        login: author,
        userId: tags['user-id'] || (own ? viewerId : ''),
        displayName: tags['display-name'] || author,
        color: /^#[0-9a-f]{6}$/i.test(tags.color ?? '') ? tags.color! : '',
        first: tags['first-msg'] === '1',
        text: messageText,
        emotes: parseEmotes(messageText, tags.emotes),
      },
    })
  }

  const connect = () => {
    try {
      socket = socketFactory('wss://irc-ws.chat.twitch.tv:443')
    } catch {
      return unavailable()
    }
    const current = socket
    timer = setTimeout(unavailable, 12_000)
    current.addEventListener('open', () => {
      if (current !== socket) return
      current.send('CAP REQ :twitch.tv/tags twitch.tv/commands\r\n')
      if (auth) current.send(`PASS oauth:${auth.token}\r\n`)
      current.send(`NICK ${nick}\r\n`)
    })
    current.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string') return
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
  if (!loginPattern.test(channel) || !loginPattern.test(nick) || (auth && !/^\S+$/.test(auth.token))) unavailable()
  else connect()

  return {
    send: (text: string) => {
      if (!auth || !joined || socket?.readyState !== 1 || pending) return false
      if (!text.trim() || /[\r\n\0]/.test(text) || [...text].length > 500) return false
      pending = { text, timeout: setTimeout(clearPending, 10_000) }
      socket.send(`PRIVMSG ${room} :${text}\r\n`)
      return true
    },
    leave: () => {
      if (joined && socket?.readyState === 1) socket.send(`PART ${room}\r\n`)
      disconnect()
      seen.clear()
    },
  }
}
