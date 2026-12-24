import type { Target } from '../routes'
import { targetOf } from '../routes'

/** Public presentation fields from the current selection. Absent fields leave directory information intact. */
export type WatchDetails = {
  name?: string
  title?: string
  avatar?: string
  description?: string
  game?: string
  viewers?: string
  startedAt?: string
  tags?: string[]
  mature?: boolean
  login?: string
  verified?: boolean
}

type Meta = { url?: string, username?: string, title?: string, description?: string, image?: string }

const text = (value: unknown) => {
  if (typeof value !== 'string' || /\.m3u8\b|[?&](?:token|sig|nauth|nauthsig)=/i.test(value)) return
  return value.trim().replace(/\s+/g, ' ').slice(0, 500) || undefined
}

const avatar = (value: unknown) => {
  const url = typeof value === 'string' && URL.parse(value)
  if (url && url.origin === 'https://static-cdn.jtvnw.net' && !url.username && !url.password && !url.search && !url.hash &&
    /^\/jtv_user_pictures\/[\w.-]+\.(?:png|jpe?g|webp|avif)$/i.test(url.pathname)) return url.href
}

const matches = (target: Target, url: unknown) => {
  if (typeof url !== 'string') return false
  if (target.kind === 'clip' && url === 'https://www.twitch.tv/clip/' + target.id) return true
  const found = targetOf(url)
  return found?.kind === target.kind && found.id === target.id
}

/** Interpret only metadata for the selected watch page, never its recommended videos. */
export const watchDetails = (target: Target, meta: Meta, scripts: string[]): WatchDetails | undefined => {
  if (meta.url && !matches(target, meta.url)) return
  const graph = scripts.flatMap(raw => {
    try {
      const data = JSON.parse(raw)
      return Array.isArray(data?.['@graph']) ? data['@graph'] : data
    } catch { return [] }
  })
  const video = graph.find(node => node?.['@type'] === 'VideoObject' && (!node.url || matches(target, node.url)) &&
    (target.kind !== 'live' || node.publication?.isLiveBroadcast === true))
  const details: WatchDetails = {}
  if (target.kind === 'live') {
    if (meta.username && meta.username.toLowerCase() !== target.id) return
    const profile = graph.find(node => node?.['@type'] === 'ProfilePage')?.mainEntity
    const person = profile?.['@type'] === 'Person' && matches(target, profile.url) ? profile : undefined
    if (!person && !meta.username && !meta.url) return
    const name = text(person?.name) ?? text(meta.username)
    const image = avatar(person?.image) ?? avatar(meta.image)
    const bio = text(person?.description)
    if (name) Object.assign(details, { login: target.id, name })
    if (image) details.avatar = image
    if (bio) details.description = bio

    // The live VideoObject names the channel. Its description is the broadcast title.
    const title = text(video?.description)
    if (title) {
      details.title = title
      const summary = text(meta.description)
      const suffix = summary?.startsWith(title) && summary.slice(title.length)
      const match = suffix && /^ \| Streaming (.+?)(?: for (\d+(?:,\d{3})* viewers?))?\.$/i.exec(suffix)
      if (match) {
        details.game = match[1]
        if (match[2]) details.viewers = match[2].replaceAll(',', '')
      }
    }
    const start = video?.publication?.startDate
    if (typeof start === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(start) && Number.isFinite(Date.parse(start))) details.startedAt = start
  } else {
    const title = (text(video?.name) ?? text(meta.title))?.replace(/ - Twitch$/i, '')
    if (title && title.toLowerCase() !== 'twitch') details.title = title
    const person = video?.author
    const author = typeof person?.url === 'string' && targetOf(person.url)
    if (author && author.kind === 'live') {
      details.login = author.id
      details.name = text(person.name) ?? author.id
      const image = avatar(person.image)
      if (image) details.avatar = image
    }
  }
  return Object.keys(details).length ? details : undefined
}
