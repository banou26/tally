import { eligible, publicQuery } from './catalog'
import { targetOf } from './routes'

const query = `query TallyAbout($login: String!) {
  user(login: $login) {
    login followers { totalCount }
    stream { isMature game { slug } }
    channel { socialMedias { title url } }
    panels { type ... on DefaultPanel { title description linkURL imageURL } }
  }
}`

type Panel = { type?: string, title?: string, description?: string, linkURL?: string, imageURL?: string }
type User = {
  login?: string, followers?: { totalCount?: number },
  stream?: { isMature?: boolean, game?: { slug?: string } },
  channel?: { socialMedias?: { title?: string, url?: string }[] },
  panels?: Panel[],
}

/** A public creator profile, with a canonical destination independent of the custom label. */
export type ProfileLink = {
  site: 'YouTube' | 'X' | 'Instagram' | 'TikTok' | 'Bluesky' | 'GitHub', href: string, label: string,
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
}

const card = (row: Panel) => {
  if (row?.type !== 'DEFAULT') return []
  const title = text(row.title, 100)
  const body = text(row.description, 4000)
  const link = profile(row.linkURL, title)
  if ((row.linkURL && !link) || (row.title && !title) || (row.description && !body) || unsuitable(title + '\n' + body)) return []
  const src = text(row.imageURL, 200)
  const image = /^https:\/\/panels\.twitch\.tv\/panel-\d{1,24}-[a-zA-Z0-9-]{8,128}$/.test(src) ? src : undefined
  if (!title && !body && !link) return []
  return [{ title, body, image, link }]
}

/** Fetch the public follower total and informational panels for this exact channel only. */
export const channelAbout = async (login: string, signal: AbortSignal) => {
  signal.throwIfAborted()
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') throw Error('Invalid channel.')
  const { user } = await publicQuery<{ user?: User }>(query, { login }, signal)
  signal.throwIfAborted()
  if (typeof user?.login !== 'string' || user.login.toLowerCase() !== login || user.stream?.isMature ||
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
  return {
    followers: total != null && Number.isSafeInteger(total) && total >= 0 ? total : undefined,
    links: [...links.values()],
    panels: Array.isArray(user.panels) ? user.panels.slice(0, 36).flatMap(card) : [],
  }
}
