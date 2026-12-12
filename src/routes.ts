/** Public viewing targets only. Playback URLs and credentials never enter a route. */
export type Target = { kind: 'live', id: string } | { kind: 'clip', id: string } | { kind: 'video', id: string, seconds: number }

const login = /^[a-z0-9_]{1,25}$/i
const clip = /^[a-z0-9_-]{1,128}$/i
const reserved = new Set(['directory', 'settings', 'search', 'downloads', 'videos', 'login', 'signup', 'subscriptions'])

const offset = (time: string | null) => {
  const match = /^(?:(\d{1,4})h)?(?:(\d{1,3})m)?(?:(\d{1,8})s?)?$/.exec(time ?? '')
  return match ? Number(match[1] ?? 0) * 3_600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0) : 0
}

/** Parse channel names and Twitch's public watch links, dropping tracking parameters. */
export const targetOf = (raw: string): Target | undefined => {
  const value = raw.trim()
  const name = value.replace(/^@/, '')
  if (login.test(name) && !reserved.has(name.toLowerCase())) return { kind: 'live', id: name.toLowerCase() }
  const url = URL.parse(value.includes('://') ? value : 'https://' + value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return
  const path = url.pathname.replace(/\/$/, '').slice(1)
  const [first, second, third, extra] = path.split('/')
  if (extra !== undefined || !first) return
  if (url.hostname === 'clips.twitch.tv') {
    if (!second && clip.test(first)) return { kind: 'clip', id: first }
    return
  }
  if (!['www.twitch.tv', 'twitch.tv', 'm.twitch.tv'].includes(url.hostname)) return
  if (first === 'videos' && second && /^\d{1,24}$/.test(second) && !third) {
    return { kind: 'video', id: second, seconds: offset(url.searchParams.get('t')) }
  }
  if (!login.test(first) || reserved.has(first.toLowerCase())) return
  if (!second) return { kind: 'live', id: first.toLowerCase() }
  if (second === 'clip' && third && clip.test(third)) return { kind: 'clip', id: third }
}

/** Stable app fragment for browser history and leader-selected content. */
export const route = (target: Target) => {
  const time = target.kind === 'video' && target.seconds ? '?t=' + target.seconds + 's' : ''
  return '#/' + target.kind + '/' + target.id + time
}

/** Accept only canonical app routes, including when sent by a party leader. */
export const fromRoute = (value: string) => {
  const match = /^#\/(live|video|clip)\/([\w-]+)(\?t=\d{1,8}s)?$/.exec(value)
  if (!match) return
  const [, kind, id, time = ''] = match
  const target = targetOf(kind === 'live' ? id! : kind === 'clip' ? 'clips.twitch.tv/' + id : 'twitch.tv/videos/' + id + time)
  if (target && route(target) === value) return target
}

/** Twitch's own watch page, including the selected archive position. */
export const twitchLink = (target: Target) => target.kind === 'clip'
  ? 'https://clips.twitch.tv/' + target.id
  : 'https://www.twitch.tv/' + (target.kind === 'live' ? target.id : 'videos/' + target.id + (target.seconds ? '?t=' + target.seconds + 's' : ''))

/** Embed under the current site or the FKN tenant with its outer shell. */
export const embed = (target: Target, parents: string[], chat = false) => {
  const url = new URL(chat ? 'https://www.twitch.tv/embed/' + target.id + '/chat'
    : target.kind === 'clip' ? 'https://clips.twitch.tv/embed' : 'https://player.twitch.tv/')
  for (const host of new Set(parents)) url.searchParams.append('parent', host)
  if (!chat) {
    url.searchParams.set('autoplay', 'false')
    if (target.kind === 'video') {
      url.searchParams.set('video', 'v' + target.id)
      if (target.seconds) url.searchParams.set('time', target.seconds + 's')
    } else url.searchParams.set(target.kind === 'clip' ? 'clip' : 'channel', target.id)
  } else url.searchParams.set('darkpopout', '')
  return url.href
}

/** The sandbox has a dynamic hostname. Firefox omits ancestorOrigins. */
export const parents = () => {
  const hosts = [location.hostname]
  for (const origin of Array.from(location.ancestorOrigins ?? [])) {
    const host = URL.parse(origin)?.hostname
    if (host) hosts.push(host)
  }
  if (window !== window.top && location.hostname.endsWith('.sdbx.app')) hosts.push('fkn.app')
  return hosts
}
