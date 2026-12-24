import type { Frame } from '@fkn/lib'
import { lacksCurrentUrl, type Session } from './auth'
import { attribute, avatar, isFatalFrameError, readOptions, site } from './card-fields'
import { delay } from './delay'
import { channelPath, desktopTwitch } from './routes'

export type StoryHint = { image?: string, unread?: boolean }

const following = '/directory/following'
// Twitch labels a nested element inside the nav button. Keep the match within that rail.
const entry = 'nav :is([class*="storiesLeftNavSection"] > button, button:has(' +
  '[aria-label="Open stories" i], [title="Open stories" i], [aria-label="Ouvrir les stories" i], [title="Ouvrir les stories" i]))'
const enabled = entry + ':not(:disabled):not([aria-disabled="true"])'

/** The existing directory read can supply an avatar and unread hint. Zero unread does not mean empty. */
export const storyHint = async (frame: Frame): Promise<StoryHint | undefined> => {
  const matches = frame.locator(entry)
  if (await matches.count({ timeout: 1000 }) !== 1) return
  const button = matches.first()
  const [src, status] = await Promise.all([attribute(button, 'img', 'src'), attribute(button, '[aria-label]', 'aria-label')])
  const label = status?.trim() ?? ''
  const unread = /^(?:0\b|no (?:new |unread )?stories|aucune stor)/i.test(label) ? false
    : /^[1-9]\d*\b.*(?:unread stories|stories non lues)/i.test(label) ? true : undefined
  return { image: avatar(src), unread }
}

const viewer = [
  '[class*="storiesCarouselCurrentItem"]',
  '[class*="storiesViewer" i]', '[class*="storyViewer" i]', '[class*="storiesPlayer" i]',
  '[data-a-target="stories-viewer"]',
  '[role="dialog"]:has([aria-label*="story" i], [aria-label*="stories" i], [class*="StoryPlayer" i])',
  '[aria-modal="true"]:has(button[aria-label="Pause" i], button[aria-label="Play" i]):has(video, img)',
  'button[aria-label="Next story" i]', 'button[aria-label="Story suivante" i]',
].join(', ')

const visible = async (frame: Frame, selector: string) => {
  const parts = frame.locator(selector)
  const count = Math.min(8, await parts.count({ timeout: 1200 }))
  // A previous slide can stay mounted, hidden, before the new visible one.
  for (let i = 0; i < count; i++) {
    if (await parts.nth(i).isVisible({ timeout: 1200 })) return true
  }
  return false
}
const atFollowing = async (frame: Frame, signal: AbortSignal, viewing = false) => {
  let address: string
  try {
    address = await frame.currentUrl()
    // A new document can be announced before its address. Never click again during this gap.
    for (let i = 0; !address && i < 10; i++) {
      await delay(150, signal)
      address = await frame.currentUrl()
    }
  } catch (error) {
    if (!lacksCurrentUrl(error)) throw error
    // The requested Following URL and the host-scoped Stories control are both required.
    address = frame.url()
  }
  const url = URL.parse(address)
  if (url?.origin !== site || url.username || url.password) return false
  const path = url.pathname.replace(/\/$/, '')
  if (path === following) return true
  if (!viewing) return false
  const channel = /^(\/[^/]+)\/stories(?:\/[\w-]+)?$/i.exec(path)?.[1]
  return /^\/stories(?:\/[\w-]+){0,2}$/i.test(path) || !!(channel && channelPath(channel))
}

/** Only a viewer's explicit request opens Stories. The native viewer owns ordering, media and read state. */
export const openStories = async (session: Session, iframe: HTMLIFrameElement, signal: AbortSignal,
  ready: () => void, close: () => void, suspend: () => void) => {
  signal.throwIfAborted()
  const frame = await session.attach(iframe, close)
  const allowed = async (category: 'storage' | 'interaction', reason: string) => {
    signal.throwIfAborted()
    const [permission] = await frame.requestPermissions([{ category, reason }])
    signal.throwIfAborted()
    return !!permission?.allow
  }
  // Stories controls only have generated class names, and looking for a piece of one counts as reading the page.
  if (!await allowed('storage', readOptions.reason)) return 'denied'
  await frame.goto(desktopTwitch(site + following), { waitUntil: 'commit', timeout: 15_000 })
  let loaded = 0
  for (let step = 0; step < 30; step++) {
    signal.throwIfAborted()
    if (await visible(frame, '[data-a-target="login-button"], [data-a-target="passport-login-button"]')) return 'guest'
    if (await visible(frame, entry)) break
    // Twitch sometimes omits the entry entirely. Wait for the account and the Following
    // navigation to settle before distinguishing that case from an unfinished page.
    const complete = await visible(frame, '[data-a-target="user-menu-toggle"] img') &&
      await visible(frame, 'nav a[href="/directory/following"]') &&
      await visible(frame, 'main a[href="/directory/following/live"]')
    loaded = complete ? loaded + 1 : 0
    if (loaded >= 7 && await atFollowing(frame, signal) && await frame.locator(entry).count() === 0) return 'empty'
    await delay(250, signal)
  }
  if (!await atFollowing(frame, signal) || await frame.locator(entry).count() !== 1 || !await visible(frame, entry)) return 'unavailable'
  if (!await visible(frame, enabled)) return 'empty'
  const reason = 'Open Stories from your Following page'
  if (!await allowed('interaction', reason)) return 'denied'
  if (!await atFollowing(frame, signal) || await frame.locator(entry).count() !== 1 || !await visible(frame, enabled) ||
    await visible(frame, viewer)) return 'unavailable'
  signal.throwIfAborted()
  if (!iframe.isConnected || document.hidden) return 'unavailable'
  await frame.locator(enabled).first().click({ reason, timeout: 2400 })

  let shown = false
  let misses = 0
  while (!signal.aborted) {
    let open = false
    try {
      if (!await atFollowing(frame, signal, true)) return shown ? 'closed' : 'unavailable'
      open = await visible(frame, viewer)
    } catch (error) {
      signal.throwIfAborted()
      if (isFatalFrameError(error)) {
        if (shown) return 'closed'
        throw error
      }
      // Switching stories can replace the document between count() and isVisible().
      // Cover it during the handoff. Only a fresh match can make it interactive again.
    }
    signal.throwIfAborted()
    if (open) {
      if (!shown || misses) ready()
      shown = true
      misses = 0
    } else {
      if (shown && !misses) suspend()
      if (++misses >= (shown ? 7 : 24)) return shown ? 'closed' : 'unavailable'
    }
    await delay(open ? 650 : 200, signal)
  }
  return 'closed'
}
