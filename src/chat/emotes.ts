import type { TwitchEmote } from './irc'

/** A chat image with its original text for alt text and copying. */
export type Emote = {
  code: string
  provider: 'Twitch' | 'BetterTTV' | '7TV' | 'FrankerFaceZ'
  url: string
}

/** Community emotes keyed by their case-sensitive chat spelling. */
export type EmoteMap = ReadonlyMap<string, Emote>

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {}

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)

const ffzSet = (data: unknown, channel: boolean) => {
  const { room, sets, default_sets } = fields(data)
  const ids = channel ? [fields(room).set] : list(default_sets)
  return ids.flatMap(id => typeof id === 'number' ? list(fields(fields(sets)[id]).emoticons) : [])
}

const community = (provider: Exclude<Emote['provider'], 'Twitch'>, entry: unknown): Emote | undefined => {
  const item = fields(entry)
  const code = provider === 'BetterTTV' ? item.code : item.name
  if (typeof code !== 'string' || !/^\S{1,128}$/u.test(code)) return
  const { id } = item
  if (provider === 'FrankerFaceZ') {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return
    const animated = fields(item.animated)
    const motion = animated[2] || animated[1]
    const scale = (motion ? animated : fields(item.urls))[2] ? 2 : 1
    return { code, provider, url: `https://cdn.frankerfacez.com/emote/${id}/${motion ? 'animated/' : ''}${scale}` }
  }
  if (!validId(id)) return
  const url = provider === 'BetterTTV'
    ? `https://cdn.betterttv.net/emote/${id}/2x`
    : `https://cdn.7tv.app/emote/${id}/2x.webp`
  return { code, provider, url }
}

/** Fetch channel before global in priority order, breaking ties by BetterTTV, 7TV, then FFZ. */
export const loadEmotes = async (broadcasterId?: string, signal?: AbortSignal): Promise<EmoteMap> => {
  signal?.throwIfAborted()
  const timeout = AbortSignal.timeout(6_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  const get = async (url: string): Promise<unknown> => {
    try {
      const response = await fetch(url, {
        credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: deadline,
      })
      if (response.ok) return await response.json()
    } catch {
      signal?.throwIfAborted()
    }
  }
  const seven = async (id?: string) => {
    const base = 'https://7tv.io/v3'
    if (!id) return fields(await get(`${base}/emote-sets/global`)).emotes
    const user = fields(await get(`${base}/users/twitch/${id}`))
    const embedded = fields(user.emote_set).emotes
    if (Array.isArray(embedded) || !validId(user.emote_set_id)) return embedded
    return fields(await get(`${base}/emote-sets/${user.emote_set_id}`)).emotes
  }
  const sets = async (id?: string) => {
    const [better, sevenTv, ffz] = await Promise.all([
      get(`https://api.betterttv.net/3/cached/${id ? `users/twitch/${id}` : 'emotes/global'}`),
      seven(id),
      get(`https://api.frankerfacez.com/v1/${id ? `room/id/${id}` : 'set/global'}`),
    ])
    const bttv = fields(better)
    return [
      ['BetterTTV', id ? [...list(bttv.channelEmotes), ...list(bttv.sharedEmotes)] : list(better)],
      ['7TV', list(sevenTv)],
      ['FrankerFaceZ', ffzSet(ffz, !!id)],
    ] as const
  }
  const channel = broadcasterId && /^\d+$/.test(broadcasterId) ? sets(broadcasterId) : []
  const groups = await Promise.all([channel, sets()])
  signal?.throwIfAborted()
  const result = new Map<string, Emote>()
  for (const [provider, entries] of groups.flat()) {
    for (const entry of entries) {
      const emote = community(provider, entry)
      if (emote && !result.has(emote.code)) result.set(emote.code, emote)
    }
  }
  return result
}

/** Twitch spans win. Community codes match only entire whitespace-delimited words. */
export const tokenize = (text: string, native: readonly TwitchEmote[], emotes: EmoteMap): (string | Emote)[] => {
  const tokens: (string | Emote)[] = []
  let cursor = 0
  const insert = (start: number, end: number, emote: Emote) => {
    if (start > cursor) tokens.push(text.slice(cursor, start))
    tokens.push(emote)
    cursor = end
  }
  const words = text.matchAll(/\S+/gu)
  let next = words.next()
  const until = (limit: number) => {
    while (!next.done && next.value.index < limit) {
      const { 0: code, index } = next.value
      const emote = emotes.get(code)
      if (emote && index >= cursor && index + code.length <= limit) insert(index, index + code.length, emote)
      next = words.next()
    }
  }
  for (const { id, start, end } of native) {
    if (start < cursor || end <= start || end > text.length || !validId(id)) continue
    until(start)
    const url = `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`
    insert(start, end, { code: text.slice(start, end), provider: 'Twitch', url })
  }
  until(text.length)
  if (cursor < text.length) tokens.push(text.slice(cursor))
  return tokens
}

/** Complete a single draft word, with @ for names only and : for emotes only. */
export const complete = (prefix: string, emotes: EmoteMap, names: readonly string[]): string[] => {
  const query = prefix.replace(/^[@:]/, '').toLowerCase()
  if (!query) return []
  const matches = (word: string) => word.toLowerCase().startsWith(query)
  const mentions = prefix.startsWith('@')
  const results = new Set(mentions ? [] : [...emotes.keys()].filter(matches))
  if (!prefix.startsWith(':')) {
    for (const name of names) if (matches(name)) results.add(mentions ? `@${name}` : name)
  }
  return [...results]
}
