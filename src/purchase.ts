import type { Frame } from '@fkn/lib'
import { lacksCurrentUrl, type Session } from './auth'
import { site } from './card-fields'
import { delay } from './delay'
import { desktopTwitch, targetOf } from './routes'

export type PurchaseIntent =
  | { kind: 'subscribe', login: string, name?: string, subscribed?: boolean | 'unknown' }
  | { kind: 'gift', login: string, name?: string }
  | { kind: 'bits' }

const visible = async (frame: Frame, selector: string) => {
  const match = frame.locator(selector)
  return await match.count({ timeout: 1200 }) > 0 && match.first().isVisible({ timeout: 1200 })
}

const checkLocation = async (frame: Frame, intent: PurchaseIntent): Promise<'match' | 'guest' | 'wrong'> => {
  let url: URL | undefined
  try {
    url = new URL(await frame.currentUrl())
  } catch (error) {
    if (!lacksCurrentUrl(error)) throw error
    return URL.parse(frame.url())?.origin === site ? 'match' : 'wrong'
  }
  if (url.origin !== site) return 'wrong'
  if (/^\/(?:login|signup)(?:\/|$)/i.test(url.pathname)) return 'guest'
  if (intent.kind === 'bits') return /^\/bits\/?$/i.test(url.pathname) ? 'match' : 'wrong'
  return url.pathname.toLowerCase() === '/subs/' + intent.login ? 'match' : 'wrong'
}

/** Canonical Twitch URL for a channel subscription, gift sub, or Bits purchase. */
export const purchaseLink = (intent: PurchaseIntent) => {
  if (intent.kind === 'bits') return site + '/bits'
  if (!/^[a-z0-9_]{1,25}$/.test(intent.login) || targetOf(intent.login)?.kind !== 'live') throw Error('Invalid channel.')
  return site + '/subs/' + intent.login + (intent.kind === 'gift' ? '?gift=true' : '')
}

/** Resolve the desktop Twitch checkout URL for an attached subscription, gift sub, or Bits frame. */
export const purchaseAddress = (intent: PurchaseIntent) => desktopTwitch(purchaseLink(intent))

/** Human-readable heading shown for the in-app Twitch purchase dialog. */
export const purchaseTitle = (intent: PurchaseIntent) => {
  if (intent.kind === 'bits') return 'Get Bits'
  const name = intent.name || intent.login
  if (intent.kind === 'gift') return 'Gift a Sub to ' + name
  return (intent.subscribed === true || intent.subscribed === 'unknown' ? 'Subscription for ' : 'Subscribe to ') + name
}

/** Attach a visible Twitch purchase page on the viewer's session without taking extra clicks or permissions. */
export const openPurchase = async (
  session: Session, iframe: HTMLIFrameElement, intent: PurchaseIntent, signal: AbortSignal,
  ready: () => void, close: () => void,
): Promise<'open' | 'guest' | 'unavailable'> => {
  const destination = purchaseAddress(intent)
  signal.throwIfAborted()
  const frame = await session.attach(iframe, close)
  signal.throwIfAborted()
  await frame.goto(destination, { waitUntil: 'commit', timeout: 25_000 })
  const target = intent.kind === 'bits'
    ? '[data-a-target="bits-buy-card"]'
    : '[data-a-target="sub-modal"], [data-a-target="subscribe-button-tier-1000"], [data-a-target="sub-view-gift-button"], ' +
      '[data-a-target="gift-button-1"], [data-a-target="gift-button-oneclick-1"]'
  for (let step = 0; step < 40; step++) {
    signal.throwIfAborted()
    if (await visible(frame, '[data-a-target="passport-login-button"], [data-a-target="login-button"]')) return 'guest'
    const state = await checkLocation(frame, intent)
    if (state === 'guest') return 'guest'
    if (state === 'match') {
      if (await visible(frame, target)) {
        ready()
        return 'open'
      }
      if (step >= 10 && await frame.locator('main').count({ timeout: 1200 }) > 0) {
        ready()
        return 'open'
      }
    }
    await delay(250, signal)
  }
  return 'unavailable'
}
