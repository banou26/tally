import type { Row } from './history'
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
const sizes = ['2x.webp', '1x.webp', '3x.webp', '4x.webp', '2x.avif', '1x.avif', '3x.avif', '4x.avif']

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
    const motion = animated[2] || animated[1] || animated[4]
    const images = motion ? animated : fields(item.urls)
    const scale = [2, 1, 4].find(n => images[n]) ?? 1
    return { code, provider, url: `https://cdn.frankerfacez.com/emote/${id}/${motion ? 'animated/' : ''}${scale}` }
  }
  if (!validId(id)) return
  if (provider === 'BetterTTV') return { code, provider, url: `https://cdn.betterttv.net/emote/${id}/2x` }
  const files = list(fields(fields(item.data).host).files).map(file => fields(file).name)
  const size = sizes.find(name => files.includes(name)) ?? '2x.webp'
  return { code, provider, url: `https://cdn.7tv.app/emote/${id}/${size}` }
}

/** Publish ready sets as they arrive. Channel beats global, then BetterTTV, 7TV and FFZ break ties. */
export const loadEmotes = async (
  broadcasterId?: string, signal?: AbortSignal, update?: (emotes: EmoteMap) => void,
): Promise<EmoteMap> => {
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
    const set = fields(user.emote_set)
    const setId = set.id ?? user.emote_set_id
    if (Array.isArray(set.emotes) || !validId(setId)) return set.emotes
    return fields(await get(`${base}/emote-sets/${setId}`)).emotes
  }
  const better = async (id?: string) => {
    const data = await get(`https://api.betterttv.net/3/cached/${id ? `users/twitch/${id}` : 'emotes/global'}`)
    if (!id) return list(data)
    const user = fields(data)
    return [...list(user.channelEmotes), ...list(user.sharedEmotes)]
  }
  const sets = (id?: string) => [
    ['BetterTTV', better(id)],
    ['7TV', seven(id).then(list)],
    ['FrankerFaceZ', get(`https://api.frankerfacez.com/v1/${id ? `room/id/${id}` : 'set/global'}`).then(data => ffzSet(data, !!id))],
  ] as const
  const channel = broadcasterId && /^\d+$/.test(broadcasterId) ? sets(broadcasterId) : []
  const requests = [...channel, ...sets()]
  const groups = requests.map(() => [] as Emote[])
  let result = new Map<string, Emote>()
  await Promise.all(requests.map(async ([provider, entries], index) => {
    const data = await entries
    signal?.throwIfAborted()
    const group = groups[index]!
    for (const entry of data) {
      const emote = community(provider, entry)
      if (emote) group.push(emote)
    }
    if (!group.length) return
    result = new Map()
    for (const set of groups) {
      for (const emote of set) if (!result.has(emote.code)) result.set(emote.code, emote)
    }
    update?.(result)
  }))
  return result
}

const twitch = (text: string, { start, end, id }: TwitchEmote): Emote | undefined => {
  if (start < 0 || end <= start || end > text.length || !validId(id)) return
  const url = `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`
  return { code: text.slice(start, end), provider: 'Twitch', url }
}

/** Only offer native codes seen in visible chat. Untagged text still uses the community catalog. */
export const draftEmotes = (community: EmoteMap, rows: readonly Pick<Row, 'text' | 'emotes' | 'removed'>[]): EmoteMap => {
  const result = new Map(community)
  for (const row of rows) {
    if (row.removed) continue
    for (const span of row.emotes) {
      const emote = twitch(row.text, span)
      if (emote && /^\S{1,128}$/u.test(emote.code)) result.set(emote.code, emote)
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
  for (const span of native) {
    if (span.start < cursor) continue
    const emote = twitch(text, span)
    if (!emote) continue
    until(span.start)
    insert(span.start, span.end, emote)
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
