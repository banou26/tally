/** Public viewing targets only. Playback URLs and credentials never enter a route. */
export type Target = { kind: 'live', id: string } | { kind: 'clip', id: string } | { kind: 'video', id: string, seconds: number }

const login = /^[a-z0-9_]{1,25}$/i
const clip = /^[a-z0-9_-]{1,128}$/i
const reserved = new Set(['directory', 'settings', 'search', 'downloads', 'videos', 'login', 'signup', 'subscriptions'])
/** Public links from both the installed app and the website open here. */
export const site = 'https://tally.fkn.app'
const standalone = import.meta.env.MODE !== 'package'

/** Only a single channel segment is a watch path. Assets and app pages stay outside the channel namespace. */
export const channelPath = (path: string): Extract<Target, { kind: 'live' }> | undefined => {
  const id = /^\/([a-z0-9_]{1,25})\/?$/i.exec(path)?.[1]?.toLowerCase()
  if (id && !reserved.has(id) && !['assets', 'following', 'privacy', 'video', 'clip'].includes(id)) return { kind: 'live', id }
}

const offset = (time: string | null) => {
  const match = /^(?:(\d{1,4})h)?(?:(\d{1,3})m)?(?:(\d{1,8})s?)?$/.exec(time ?? '')
  return match ? Number(match[1] ?? 0) * 3_600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0) : 0
}

const recordingPath = (path: string, search: string): Extract<Target, { kind: 'video' }> | undefined => {
  const id = /^\/videos\/(\d{1,24})\/?$/.exec(path)?.[1]
  if (id) return { kind: 'video', id, seconds: offset(new URLSearchParams(search).get('t')) }
}

/** Parse channel names and Twitch's public watch links, dropping tracking parameters. */
export const targetOf = (raw: string): Target | undefined => {
  const value = raw.trim()
  const name = value.replace(/^@/, '')
  if (login.test(name) && !reserved.has(name.toLowerCase())) return { kind: 'live', id: name.toLowerCase() }
  const url = URL.parse(value.includes('://') ? value : 'https://' + value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return
  if (url.origin === site) return url.hash ? fromRoute(url.hash) : channelPath(url.pathname) ?? recordingPath(url.pathname, url.search)
  const path = url.pathname.replace(/\/$/, '').slice(1)
  const [first, second, third, extra] = path.split('/')
  if (extra !== undefined || !first) return
  if (url.hostname === 'clips.twitch.tv') {
    if (!second && clip.test(first)) return { kind: 'clip', id: first }
    return
  }
  if (!['www.twitch.tv', 'twitch.tv', 'm.twitch.tv'].includes(url.hostname)) return
  if (first === 'videos') return recordingPath(url.pathname, url.search)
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
export const fromRoute = (value: string): Target | undefined => {
  const match = /^#\/(live|video|clip)\/([\w-]+)(\?t=\d{1,8}s)?$/.exec(value)
  if (!match) return
  const [, kind, id, time = ''] = match
  const target = targetOf(kind === 'live' ? id! : kind === 'clip' ? 'clips.twitch.tv/' + id : 'twitch.tv/videos/' + id + time)
  if (target && route(target) === value) return target
}

/** The detached chat is a Tally view, never a player target or a Watch Together destination. */
export const chatRoute = (hash: string) => {
  const name = /^#\/chat\/([a-z0-9_]{1,25})$/.exec(hash)?.[1]
  return name && !reserved.has(name) ? name : undefined
}

/** The package runs in a tenant. Its new tab opens the standalone Tally website. */
export const chatHref = (login: string) => (standalone ? '' : site) + '/#/chat/' + login

/** Normalize chat links without treating them as watch targets or importing embedding options. */
export const chatDestination = (input: string | URL) => {
  const url = typeof input === 'string' ? URL.parse(input.includes('://') ? input : 'https://' + input) : input
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.port || url.username || url.password) return
  if (url.origin === site && url.pathname === '/') {
    const channel = chatRoute(url.hash)
    return channel && chatHref(channel)
  }
  if (!['www.twitch.tv', 'twitch.tv', 'm.twitch.tv'].includes(url.hostname)) return
  const name = /^\/chat\/embed\/?$/i.test(url.pathname) ? url.searchParams.get('channel')
    : /^\/(?:(?:embed|popout)\/)?([a-z0-9_]{1,25})\/chat\/?$/i.exec(url.pathname)?.[1]
  const channel = name && chatRoute('#/chat/' + name.toLowerCase())
  if (channel) return chatHref(channel)
}

/** Open a Tally chat destination from a user gesture without disturbing the current player. */
export const openChatWindow = (href: string) => window.open(href, '_blank', 'noopener,noreferrer,popup,width=410,height=750')

/** The FKN shell owns its pathname. Watch Together uses canonical fragments in both builds. */
export const channelHref = (id: string) => standalone && channelPath('/' + id) ? '/' + id : route({ kind: 'live', id })
export const shareLink = (target: Target) => site + (target.kind === 'live' && channelPath('/' + target.id)
  ? '/' + target.id : '/' + route(target))

/** Accept old saved fragments, including those appended to a channel path. Normalize the current entry in place. */
export const browserRoute = () => {
  const { pathname, hash, search } = location
  if (!standalone) return hash
  const target = hash ? fromRoute(hash) : channelPath(pathname) ?? recordingPath(pathname, search)
  if (!hash && target?.kind === 'video') {
    const canonical = route(target)
    history.replaceState(history.state, '', '/' + canonical)
    return canonical
  }
  if (target?.kind === 'live') {
    const canonical = channelHref(target.id)
    if (canonical.startsWith('/') && pathname + search + hash !== canonical) history.replaceState(history.state, '', canonical)
    return route(target)
  }
  if (!hash && pathname !== '/' && pathname !== '/index.html') return '#/unavailable'
  if (hash && pathname !== '/') history.replaceState(history.state, '', '/' + hash)
  return hash
}

/** Keep private media out of history and restore the last public selection on Back. */
export const leavePublicRoute = () => {
  if (browserRoute()) history.pushState(null, '', standalone ? '/' : location.pathname + location.search)
}

export const clickedChannel = (event: MouseEvent) => {
  if (!standalone || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const link = event.target instanceof Element && event.target.closest('a')
  if (!link || link.target || link.hasAttribute('download') || link.origin !== location.origin ||
    !link.getAttribute('href')?.startsWith('/') || link.hash || link.search) return
  return channelPath(link.pathname)
}

/** Twitch's own watch page, including the selected archive position. */
export const twitchLink = (target: Target) => target.kind === 'clip'
  ? 'https://clips.twitch.tv/' + target.id
  : 'https://www.twitch.tv/' + (target.kind === 'live' ? target.id : 'videos/' + target.id + (target.seconds ? '?t=' + target.seconds + 's' : ''))

/** Keep Twitch on its desktop routes so mobile user agents do not receive a redirect to m.twitch.tv. */
export const desktopTwitch = (raw: string) => {
  const url = new URL(raw)
  url.searchParams.set('no-mobile-redirect', 'true')
  return url.href
}
