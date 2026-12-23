import type { Frame } from '@fkn/lib'
import type { Session } from './auth'
import { directoryFrame, frameTask } from './auth'
import { attribute, batch, image, target, type Card } from './card-fields'
import { delay } from './delay'

export type ClipTab = 'created' | 'channel'
export type ManagedClip = { id: string, title: string, thumbnail: string, channel: string }

const dashboard = 'https://dashboard.twitch.tv'
const siteData = 'Show clips you manage'
const openOptions = 'Open download options for this clip'
const rows = '[role="grid"] [role="row"]'
const link = 'a:is([href*="/clip/"], [href^="https://clips.twitch.tv/"])'
const share = 'button:is([aria-label^="Share clip:" i], [aria-label^="Partager le clip" i]):not(:disabled):not([aria-disabled="true"])'
const media = 'a[href^="https://d1ndex63qxojbr.cloudfront.net/"]' +
  ':is([href$=".mp4"],[href*=".mp4?"]):not([aria-disabled="true"]):not([target="_blank"])'

const permitted = async (frame: Frame, category: 'storage' | 'interaction', signal: AbortSignal) => {
  const [grant] = await frame.requestPermissions([{ category, reason: category === 'storage' ? siteData : openOptions }])
  signal.throwIfAborted()
  if (!grant?.allow) throw Object.assign(Error('Twitch access declined.'), { name: 'PermissionDeniedError' })
}

const onTab = async (frame: Frame, tab: ClipTab) => {
  const url = URL.parse(await frame.currentUrl())
  const expected = '/content/clips/' + tab
  return url?.origin === dashboard && /^\/u\/[a-z0-9_]+\/content\/clips\/(created|channel)$/i.test(url.pathname) &&
    url.pathname.endsWith(expected) && await frame.locator('[role="tab"][aria-selected="true"][href$="' + expected + '"]').count() === 1
}

// Read only the selected list in a short-lived dashboard document. It owns all file addresses.
const withClips = async <T>(session: Session, tab: ClipTab, cancel: AbortSignal,
  read: (frame: Frame, signal: AbortSignal) => Promise<T>) => {
  const closed = new AbortController()
  const signal = AbortSignal.any([session.signal, cancel, closed.signal, AbortSignal.timeout(120_000)])
  signal.throwIfAborted()
  const iframe = directoryFrame('My clips')
  try {
    return await frameTask(signal, async () => {
      const frame = await session.attach(iframe, () => closed.abort(), ['dashboard.twitch.tv'])
      signal.throwIfAborted()
      await permitted(frame, 'storage', signal)
      await frame.goto(dashboard + '/content/clips/' + tab, { waitUntil: 'commit', timeout: 15_000 })
      for (let i = 0; i < 40; i++) {
        await delay(250, signal)
        if (await frame.locator('[role="grid"]').count() && await onTab(frame, tab)) {
          const empty = '[role="grid"]:not(:has([role="row"])) img:is([width="300"][height="225"], [alt="No clips" i])'
          if (await frame.locator(rows + ':has(' + link + ')').count() || await frame.locator(empty).count()) {
            signal.throwIfAborted()
            return read(frame, signal)
          }
        }
      }
      throw Error('Clip manager unavailable')
    })
  } finally {
    closed.abort()
    iframe.remove()
  }
}

const rowInfo = async (card: Card): Promise<ManagedClip | undefined> => {
  const [href, name, src] = await Promise.all([
    attribute(card, link, 'href'), attribute(card, share, 'aria-label'), attribute(card, 'img', 'src'),
  ])
  const item = target(href)
  if (!href || item?.kind !== 'clip' || !name) return
  const title = name.replace(/^(?:share clip|partager le clip)\s*:\s*/i, '').trim().slice(0, 160)
  if (!title || name === title) return
  const channel = /^\/([a-z0-9_]+)\/clip\//i.exec(new URL(href, 'https://www.twitch.tv').pathname)?.[1] ?? ''
  return { id: item.id, title, thumbnail: image(src), channel }
}

/** Only dashboard rows with a public clip link and their own Share button are eligible. */
export const managedClips = (session: Session, tab: ClipTab, cancel: AbortSignal) =>
  withClips(session, tab, cancel, async (frame, signal) => {
    const results = await batch(frame.locator(rows + ':has(' + link + '):has(' + share + ')'), signal, rowInfo)
    return [...new Map(results.rows.map(clip => [clip.id, clip])).values()]
  })

const selectedRow = async (frame: Frame, tab: ClipTab, clip: ManagedClip) => {
  // The id comes from targetOf's bounded public clip slug, never an arbitrary CSS expression.
  const match = frame.locator(rows + ':has(a:is([href$="/clip/' + clip.id + '"],[href="https://clips.twitch.tv/' + clip.id + '"]))')
  if (!await onTab(frame, tab) || await match.count() !== 1) throw Error('Clip changed')
  const item = await rowInfo(match.first())
  if (item?.id !== clip.id || item.title !== clip.title || item.channel !== clip.channel) throw Error('Clip changed')
  return match.first().locator(share)
}

// The dashboard keeps an empty, hidden dialog mounted even before Share opens.
const visibleDialogs = async (frame: Frame) => {
  const dialogs = frame.locator('[role="dialog"]')
  const count = await dialogs.count()
  if (count > 6) throw Error('Unexpected dashboard dialogs')
  const visible: Card[] = []
  for (let i = 0; i < count; i++) {
    const dialog = dialogs.nth(i)
    if (await dialog.isVisible({ timeout: 1000 })) visible.push(dialog)
  }
  return visible
}

const offers = async (frame: Frame) => {
  const available = new Map<string, Card>()
  const dialogs = await visibleDialogs(frame)
  if (dialogs.length !== 1) return available
  const links = dialogs[0]!.locator(media)
  const count = await links.count()
  if (count > 2) return available
  for (let i = 0; i < count; i++) {
    const item = links.nth(i)
    if (!await item.isVisible({ timeout: 1000 })) continue
    const label = (await item.textContent({ reason: openOptions, timeout: 1200 })).trim()
    // The dashboard says "Download Landscape Version" now. It used to leave out the last word.
    if (!/^Download (Landscape|Portrait)( Version)?$/i.test(label)) continue
    const key = /portrait/i.test(label) ? 'Download Portrait' : 'Download Landscape'
    if (available.has(key)) throw Error('Ambiguous clip format')
    available.set(key, item)
  }
  return available
}

/** Open the chosen clip's options, then wait for an explicit format before using its native link. */
export const downloadClip = (session: Session, tab: ClipTab, clip: ManagedClip, cancel: AbortSignal,
  choose: (formats: string[]) => Promise<string>) => withClips(session, tab, cancel, async (frame, signal) => {
  await selectedRow(frame, tab, clip)
  await permitted(frame, 'interaction', signal)
  const button = await selectedRow(frame, tab, clip)
  if (await button.count() !== 1 || !await button.first().isVisible() || (await visibleDialogs(frame)).length) {
    throw Error('Clip options unavailable')
  }
  signal.throwIfAborted()
  if (document.hidden) throw Error('Not visible')
  await button.first().click({ reason: openOptions, timeout: 2400 })
  for (let i = 0; i < 12; i++) {
    await delay(180, signal)
    const available = await offers(frame)
    if (!available.size) continue
    signal.throwIfAborted()
    const choice = await choose([...available.keys()])
    signal.throwIfAborted()
    await selectedRow(frame, tab, clip)
    const selected = (await offers(frame)).get(choice)
    if (!available.has(choice) || !selected || document.hidden) break
    signal.throwIfAborted()
    await selected.click({ reason: 'Download the selected clip format', timeout: 2500 })
    // Let the browser accept the attachment before removing its origin document.
    await delay(700, signal)
    return
  }
  throw Error('Download unavailable')
})
