import { eligible, publicQuery } from './catalog'
import { targetOf } from './routes'

const query = `query TallyAbout($login: String!) {
  user(login: $login) {
    login description followers { totalCount }
    stream { game { slug } }
    channel { socialMedias { title url } }
    panels { type ... on DefaultPanel { title description linkURL imageURL } }
  }
}`

type Panel = { type?: string, title?: string, description?: string, linkURL?: string, imageURL?: string }
type User = {
  login?: string, description?: string, followers?: { totalCount?: number },
  stream?: { game?: { slug?: string } },
  channel?: { socialMedias?: { title?: string, url?: string }[] },
  panels?: Panel[],
}

/** A public creator profile, with a canonical destination independent of the custom label. */
export type ProfileLink = {
  site: 'YouTube' | 'X' | 'Instagram' | 'TikTok' | 'Bluesky' | 'GitHub' | 'Facebook' | 'Discord' | 'Twitch'
  href: string, label: string,
}

const text = (value: unknown, limit: number) =>
  typeof value === 'string' && value.length <= limit ? value.trim() : ''

const promotion = /donat|paypal|patreon|ko-?fi|buymeacoffee|streamlabs|sponsor|advertis|merch|discount|coupon|affiliate|promo|membership|subscri|abonn|\b(?:tips?|gifts?|bits?|subs?|shop|store|buy|code|partner|partenaire|acheter|boutique|dons?|cadeaux)\b|[$€£¥]/i
const restricted = /casino|gambl|slots?|poker|sports?\s*bet|betting|\bbet\d|lotter|paris sportifs|alcohol|brewery|tobacco|vape|adult|nsfw|onlyfans|18\s*\+|\+\s*18/i
const unsuitable = (value: string) => {
  const plain = value.normalize('NFKD').replace(/[\p{Mark}\p{Cf}]/gu, '')
  return promotion.test(plain) || restricted.test(plain) ||
    /\b[a-z]+:\/\/|www\.|\b[a-z0-9-]{1,63}\.(?:com|net|gg|org|tv|io|shop|link)\b|<[^>]*>|\]\s*\(|[\u202a-\u202e\u2066-\u2069]/i.test(value)
}

const profile = (raw: unknown, title?: string): ProfileLink | undefined => {
  const value = text(raw, 512)
  if (!/^https:\/\/[a-z0-9.-]+\//i.test(value) || /[\\\s]|\/\.{1,2}\/|%2e/i.test(value)) return
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.port) return
  const host = url.hostname.replace(/^www\./, '')
  const path = url.pathname.slice(1).replace(/\/$/, '')
  const label = text(title, 80)
  if ((title && !label) || unsuitable(label) || unsuitable(path)) return
  const link = (site: ProfileLink['site'], origin: string): ProfileLink =>
    ({ site, label: label || site, href: 'https://' + origin + '/' + path })
  if (host === 'youtube.com' && /^(?:@[\w.-]{2,40}|(?:c|user)\/[\w.-]{1,80}|channel\/UC[\w-]{22})$/.test(path)) {
    return link('YouTube', 'www.youtube.com')
  }
  if (host === 'tiktok.com' && /^@[\w.]{2,24}$/.test(path)) return link('TikTok', 'www.tiktok.com')
  if (host === 'bsky.app' && /^profile\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(path)) return link('Bluesky', host)
  if (/^(?:i|intent|search|home|explore|login|logout|signup|register|accounts|redirect|share|settings|messages|reels?|p|stories|developers?|about|support|help|marketplace|premium|terms|privacy|notifications|ads|direct|invite)$/i.test(path)) return
  if ((host === 'twitter.com' || host === 'x.com') && /^\w{1,15}$/.test(path)) return link('X', 'x.com')
  if (host === 'instagram.com' && /^[\w.]{1,30}$/.test(path)) return link('Instagram', 'www.instagram.com')
  if (host === 'github.com' && /^[a-z0-9][a-z0-9-]{0,38}$/i.test(path)) return link('GitHub', host)
  if (host === 'facebook.com' && /^[a-z0-9.]{5,50}$/i.test(path)) return link('Facebook', 'www.facebook.com')
  if (host === 'discord.gg' && /^[\w-]{2,32}$/.test(path)) return link('Discord', host)
}

const card = (row: Panel) => {
  if (row?.type !== 'DEFAULT') return []
  const title = text(row.title, 100)
  const body = text(row.description, 4000)
  const destination = text(row.linkURL, 512)
  const link = profile(destination.replace(/^http:/i, 'https:'), title)
  if ((row.title && !title) || (row.description && !body) || unsuitable(title + '\n' + body)) return []
  if (row.linkURL && !link && (!/^https?:\/\//i.test(destination) || promotion.test(destination) || restricted.test(destination))) return []
  const src = text(row.imageURL, 200)
  const image = /^https:\/\/panels\.twitch\.tv\/panel-\d{1,24}-[a-zA-Z0-9-]{8,128}$/.test(src) ? src : undefined
  if (!title && !body && !link && !image) return []
  return [{ title, body, image, link }]
}

/** Fetch the public follower total and informational panels for this exact channel only. */
export const channelAbout = async (login: string, signal: AbortSignal) => {
  signal.throwIfAborted()
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') throw Error('Invalid channel.')
  const { user } = await publicQuery<{ user?: User }>(query, { login }, signal)
  signal.throwIfAborted()
  if (typeof user?.login !== 'string' || user.login.toLowerCase() !== login ||
    !eligible(user.stream?.game)) return
  const total = user.followers?.totalCount
  const socials = user.channel?.socialMedias
  const links = new Map<string, ProfileLink>()
  if (Array.isArray(socials)) {
    for (const item of socials.slice(0, 12)) {
      const link = profile(item?.url, item?.title)
      if (link && !links.has(link.href)) links.set(link.href, link)
    }
  }
  const panels = Array.isArray(user.panels) ? user.panels.slice(0, 36) : []
  // Interactive widgets run on Twitch. Never execute a creator's extension in Tally.
  if (panels.some(row => row?.type === 'EXTENSION')) {
    const href = 'https://www.twitch.tv/' + login + '/about'
    links.set(href, { site: 'Twitch', label: 'Interactive panels on Twitch', href })
  }
  return {
    description: text(user.description, 1000) || undefined,
    followers: total != null && Number.isSafeInteger(total) && total >= 0 ? total : undefined,
    links: [...links.values()],
    panels: panels.flatMap(card),
  }
}
