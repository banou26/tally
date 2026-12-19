import { eligible, publicQuery } from './catalog'
import { targetOf } from './routes'

const query = `query TallyAbout($login: String!) {
  user(login: $login) {
    id login description followers { totalCount }
    stream { game { slug } }
    channel {
      socialMedias { title url }
      selfInstalledExtensions {
        installation {
          id
          activationConfig { slot anchor }
          extension {
            id version name authorName summary
            iconURLs { square100 square24 }
            views { panel { height viewerURL canLinkExternalContent } }
          }
        }
      }
    }
    panels {
      id type
      ... on DefaultPanel { title description linkURL imageURL altText }
      ... on ExtensionPanel { slotID }
    }
  }
}`

type RawPanel = {
  id?: string, type?: string, title?: string | null, description?: string | null,
  linkURL?: string | null, imageURL?: string | null, altText?: string | null, slotID?: string | null,
}
type RawExtension = {
  installation?: {
    id?: string
    activationConfig?: { slot?: string | null, anchor?: string | null } | null
    extension?: {
      id?: string
      version?: string
      name?: string
      authorName?: string
      summary?: string
      iconURLs?: { square100?: string | null, square24?: string | null } | null
      views?: { panel?: { height?: number | null, viewerURL?: string | null, canLinkExternalContent?: boolean | null } | null } | null
    } | null
  } | null
}
type User = {
  id?: string
  login?: string
  description?: string | null
  followers?: { totalCount?: number }
  stream?: { game?: { slug?: string } }
  channel?: {
    socialMedias?: { title?: string | null, url?: string | null }[] | null
    selfInstalledExtensions?: RawExtension[] | null
  } | null
  panels?: RawPanel[] | null
}

/** A public creator profile or channel link with a validated HTTP(S) destination. */
export type ProfileLink = {
  site: 'YouTube' | 'X' | 'Instagram' | 'TikTok' | 'Bluesky' | 'GitHub' | 'Facebook' | 'Discord' | 'Twitch' | 'Link'
  href: string, label: string,
}

export type DefaultAboutPanel = {
  kind: 'default'
  id?: string
  title: string
  body: string
  image?: string
  alt?: string
  link?: ProfileLink
}

export type ExtensionAboutPanel = {
  kind: 'extension'
  id?: string
  slot: string
  extId: string
  version?: string
  name: string
  author?: string
  summary?: string
  icon?: string
  height: number
  twitchHref: string
}

export type AboutPanel = DefaultAboutPanel | ExtensionAboutPanel

export type MarkdownInline =
  | { type: 'text', value: string }
  | { type: 'strong', children: MarkdownInline[] }
  | { type: 'em', children: MarkdownInline[] }
  | { type: 'del', children: MarkdownInline[] }
  | { type: 'code', value: string }
  | { type: 'link', label: string, href: string }

export type MarkdownBlock =
  | { type: 'heading', level: 1 | 2 | 3, children: MarkdownInline[] }
  | { type: 'list', items: MarkdownInline[][] }
  | { type: 'paragraph', lines: MarkdownInline[][] }

const stripBidi = (value: string) => value.replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
const text = (value: unknown, limit: number) =>
  typeof value === 'string' && value.length <= limit ? stripBidi(value).trim() : ''

/** Accept only credential-free HTTP(S) URLs with a valid hostname and no control characters. */
export const safeHref = (raw: unknown): string | undefined => {
  const value = text(raw, 1024)
  if (!value || /[\u0000-\u001f\u007f\\\s]/.test(value)) return
  const normalized = /^http:\/\//i.test(value) ? 'https://' + value.slice(7) : value
  const url = URL.parse(normalized)
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return
  if (url.username || url.password || url.port || !url.hostname.includes('.')) return
  return url.href
}

const siteFromHost = (host: string): ProfileLink['site'] => {
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com') return 'YouTube'
  if (host === 'twitter.com' || host === 'x.com') return 'X'
  if (host === 'instagram.com') return 'Instagram'
  if (host === 'tiktok.com') return 'TikTok'
  if (host === 'bsky.app') return 'Bluesky'
  if (host === 'github.com') return 'GitHub'
  if (host === 'facebook.com') return 'Facebook'
  if (host === 'discord.gg' || host === 'discord.com' || host === 'discordapp.com') return 'Discord'
  if (host === 'twitch.tv' || host.endsWith('.twitch.tv')) return 'Twitch'
  return 'Link'
}

const siteFromLabel = (label: string): ProfileLink['site'] | undefined => {
  const lower = label.toLowerCase()
  if (lower.includes('youtube')) return 'YouTube'
  if (lower.includes('twitter') || /^x\b/.test(lower)) return 'X'
  if (lower.includes('instagram')) return 'Instagram'
  if (lower.includes('tiktok')) return 'TikTok'
  if (lower.includes('bluesky') || lower.includes('bsky')) return 'Bluesky'
  if (lower.includes('github')) return 'GitHub'
  if (lower.includes('facebook')) return 'Facebook'
  if (lower.includes('discord')) return 'Discord'
  if (lower.includes('twitch')) return 'Twitch'
}

const profileLink = (raw: unknown, title?: string | null): ProfileLink | undefined => {
  const href = safeHref(raw)
  if (!href) return
  const url = URL.parse(href)
  if (!url) return
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const path = url.pathname.slice(1).replace(/\/$/, '')
  const label = text(title, 120)
  const detected = siteFromHost(host)
  const site = detected !== 'Link' ? detected : siteFromLabel(label) ?? 'Link'
  const canonical = (origin: string): ProfileLink => ({
    site, label: label || site, href: 'https://' + origin + '/' + path,
  })
  if (host === 'youtube.com' && /^(?:@[\w.-]{2,40}|(?:c|user)\/[\w.-]{1,80}|channel\/UC[\w-]{22})$/.test(path)) {
    return canonical('www.youtube.com')
  }
  if (host === 'tiktok.com' && /^@[\w.]{2,24}$/.test(path)) return canonical('www.tiktok.com')
  if (host === 'bsky.app' && /^profile\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(path)) return canonical(host)
  if ((host === 'twitter.com' || host === 'x.com') && /^\w{1,15}$/.test(path)) return canonical('x.com')
  if (host === 'instagram.com' && /^[\w.]{1,30}$/.test(path)) return canonical('www.instagram.com')
  if (host === 'github.com' && /^[a-z0-9][a-z0-9-]{0,38}$/i.test(path)) return canonical(host)
  if (host === 'facebook.com' && /^[a-z0-9.]{5,50}$/i.test(path)) return canonical('www.facebook.com')
  if (host === 'discord.gg' && /^[\w-]{2,32}$/.test(path)) return canonical(host)
  return { site, label: label || (site !== 'Link' ? site : host), href }
}

const cleanAssetUrl = (raw: unknown, check: (url: URL) => boolean): string | undefined => {
  const src = text(raw, 300)
  if (!src) return
  const url = URL.parse(src)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return
  return check(url) ? url.href : undefined
}

const panelImage = (raw: unknown) => cleanAssetUrl(raw, url =>
  (url.hostname === 'panels.twitch.tv' && /^\/panel-\d{1,24}-[a-zA-Z0-9-]{8,128}$/.test(url.pathname)) ||
  (url.hostname === 'static-cdn.jtvnw.net' && /^\/[\w./-]+$/.test(url.pathname)))

const extensionIcon = (raw: unknown) => cleanAssetUrl(raw, url =>
  (url.hostname === 'extensions-discovery-images.twitch.tv' || url.hostname === 'static-cdn.jtvnw.net') &&
  /^\/[\w./-]+$/.test(url.pathname))

const parseInline = (input: string): MarkdownInline[] => {
  const nodes: MarkdownInline[] = []
  const token = /(\[[^\]\n]+\]\((?:[^()\s]+|\([^()\s]*\))+\)|`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\))*)/g
  let last = 0
  for (const match of input.matchAll(token)) {
    const start = match.index ?? 0
    if (start > last) nodes.push({ type: 'text', value: input.slice(last, start) })
    const raw = match[0]
    if (raw.startsWith('[')) {
      const split = raw.indexOf('](')
      const label = raw.slice(1, split)
      const href = safeHref(raw.slice(split + 2, -1))
      if (href && label) nodes.push({ type: 'link', label, href })
      else nodes.push({ type: 'text', value: label || raw })
    } else if (raw.startsWith('`')) {
      nodes.push({ type: 'code', value: raw.slice(1, -1) })
    } else if (raw.startsWith('**')) {
      nodes.push({ type: 'strong', children: parseInline(raw.slice(2, -2)) })
    } else if (raw.startsWith('~~')) {
      nodes.push({ type: 'del', children: parseInline(raw.slice(2, -2)) })
    } else if (raw.startsWith('*')) {
      nodes.push({ type: 'em', children: parseInline(raw.slice(1, -1)) })
    } else {
      const trailing = /[.,!?;:]+$/.exec(raw)?.[0] ?? ''
      const candidate = trailing ? raw.slice(0, -trailing.length) : raw
      const href = safeHref(candidate)
      if (href) {
        nodes.push({ type: 'link', label: candidate, href })
        if (trailing) nodes.push({ type: 'text', value: trailing })
      } else nodes.push({ type: 'text', value: raw })
    }
    last = start + raw.length
  }
  if (last < input.length) nodes.push({ type: 'text', value: input.slice(last) })
  return nodes
}

/** Parse Twitch panel markdown into safe AST blocks without ever emitting raw HTML. */
export const parsePanelMarkdown = (source: string): MarkdownBlock[] => {
  const blocks: MarkdownBlock[] = []
  let paragraph: MarkdownInline[][] = []
  let list: MarkdownInline[][] = []
  const flushParagraph = () => {
    if (paragraph.length) {
      blocks.push({ type: 'paragraph', lines: paragraph })
      paragraph = []
    }
  }
  const flushList = () => {
    if (list.length) {
      blocks.push({ type: 'list', items: list })
      list = []
    }
  }
  for (const rawLine of source.replaceAll('\r\n', '\n').split('\n')) {
    const line = rawLine.trim()
    if (!line) {
      flushParagraph()
      flushList()
      continue
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line)
    if (heading) {
      flushParagraph()
      flushList()
      blocks.push({ type: 'heading', level: heading[1]!.length as 1 | 2 | 3, children: parseInline(heading[2]!) })
      continue
    }
    const item = /^(?:[-*•])\s+(.+)$/.exec(line)
    if (item) {
      flushParagraph()
      list.push(parseInline(item[1]!))
      continue
    }
    flushList()
    paragraph.push(parseInline(line))
  }
  flushParagraph()
  flushList()
  return blocks
}

const defaultCard = (row: RawPanel): DefaultAboutPanel[] => {
  const title = text(row.title, 200)
  const body = text(row.description, 8000)
  const alt = text(row.altText, 200) || undefined
  const link = profileLink(row.linkURL, title)
  const image = panelImage(row.imageURL)
  if (!title && !body && !link && !image) return []
  return [{
    kind: 'default',
    ...(typeof row.id === 'string' && /^\d{1,24}$/.test(row.id) && { id: row.id }),
    title, body, ...(image && { image }), ...(alt && { alt }), ...(link && { link }),
  }]
}

const buildExtensions = (raw: RawExtension[] | null | undefined, login: string) => {
  const bySlot = new Map<string, ExtensionAboutPanel>()
  if (!Array.isArray(raw)) return bySlot
  for (const entry of raw.slice(0, 12)) {
    const install = entry?.installation
    const slot = text(install?.activationConfig?.slot, 64)
    const anchor = install?.activationConfig?.anchor
    const ext = install?.extension
    const panelView = ext?.views?.panel
    if (!slot || anchor !== 'PANEL' || !panelView || !ext?.id) continue
    const extId = text(ext.id.split(':')[0], 64)
    const name = text(ext.name, 100)
    if (!extId || !/^[a-z0-9]{10,48}$/i.test(extId) || !name) continue
    const rawHeight = typeof panelView.height === 'number' && Number.isFinite(panelView.height) ? Math.round(panelView.height) : 500
    const height = Math.max(200, Math.min(600, rawHeight))
    const icon = extensionIcon(ext.iconURLs?.square100) ?? extensionIcon(ext.iconURLs?.square24)
    bySlot.set(slot, {
      kind: 'extension',
      slot,
      extId,
      version: text(ext.version, 32) || undefined,
      name,
      author: text(ext.authorName, 100) || undefined,
      summary: text(ext.summary, 300) || undefined,
      icon,
      height,
      twitchHref: 'https://www.twitch.tv/' + login + '/about',
    })
  }
  return bySlot
}

/** Fetch public follower count, social links, default panels and installed extension panel metadata. */
export const channelAbout = async (login: string, signal: AbortSignal) => {
  signal.throwIfAborted()
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') throw Error('Invalid channel.')
  const { user } = await publicQuery<{ user?: User }>(query, { login }, signal)
  signal.throwIfAborted()
  if (typeof user?.login !== 'string' || user.login.toLowerCase() !== login || !eligible(user.stream?.game)) return
  const total = user.followers?.totalCount
  const socials = user.channel?.socialMedias
  const links = new Map<string, ProfileLink>()
  if (Array.isArray(socials)) {
    for (const item of socials.slice(0, 16)) {
      const link = profileLink(item?.url, item?.title)
      if (link && !links.has(link.href)) links.set(link.href, link)
    }
  }
  const installed = buildExtensions(user.channel?.selfInstalledExtensions, login)
  const rawPanels = Array.isArray(user.panels) ? user.panels.slice(0, 48) : []
  const panels: AboutPanel[] = []
  for (const row of rawPanels) {
    if (!row || typeof row !== 'object') continue
    if (row.type === 'DEFAULT') {
      panels.push(...defaultCard(row))
    } else if (row.type === 'EXTENSION') {
      const slot = text(row.slotID, 64)
      const ext = slot ? installed.get(slot) : undefined
      if (ext) {
        panels.push({
          ...ext,
          ...(typeof row.id === 'string' && /^\d{1,24}$/.test(row.id) && { id: row.id }),
        })
      }
    }
  }
  return {
    description: text(user.description, 1000) || undefined,
    followers: total != null && Number.isSafeInteger(total) && total >= 0 ? total : undefined,
    links: [...links.values()],
    panels,
  }
}
