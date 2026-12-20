import type { Frame } from '@fkn/lib'
import { expect, it, vi } from 'vite-plus/test'
import type { Session } from '../../src/auth'
import { openPurchase, purchaseAddress, purchaseLink, purchaseTitle } from '../../src/purchase'
import { parseSubscriptionState, subscriptionStatus } from '../../src/relationship'

it('builds canonical Twitch purchase URLs and rejects invalid channel targets', () => {
  expect(purchaseLink({ kind: 'subscribe', login: 'studio' })).toBe('https://www.twitch.tv/subs/studio')
  expect(purchaseLink({ kind: 'gift', login: 'studio' })).toBe('https://www.twitch.tv/subs/studio?gift=true')
  expect(purchaseLink({ kind: 'bits' })).toBe('https://www.twitch.tv/bits')
  expect(purchaseAddress({ kind: 'subscribe', login: 'studio' })).toBe('https://www.twitch.tv/subs/studio?no-mobile-redirect=true')
  expect(purchaseAddress({ kind: 'gift', login: 'studio' })).toBe('https://www.twitch.tv/subs/studio?gift=true&no-mobile-redirect=true')
  expect(purchaseAddress({ kind: 'bits' })).toBe('https://www.twitch.tv/bits?no-mobile-redirect=true')
  for (const login of ['', 'directory', '../login', 'Upper', 'foo?x=1', 'a'.repeat(26)]) {
    expect(() => purchaseLink({ kind: 'subscribe', login })).toThrow('Invalid channel.')
    expect(() => purchaseLink({ kind: 'gift', login })).toThrow('Invalid channel.')
    expect(() => purchaseAddress({ kind: 'subscribe', login })).toThrow('Invalid channel.')
    expect(() => purchaseAddress({ kind: 'gift', login })).toThrow('Invalid channel.')
  }
})

it('formats purchase dialog titles cleanly with display name fallback', () => {
  expect(purchaseTitle({ kind: 'subscribe', login: 'studio', name: 'Studio' })).toBe('Subscribe to Studio')
  expect(purchaseTitle({ kind: 'subscribe', login: 'studio' })).toBe('Subscribe to studio')
  expect(purchaseTitle({ kind: 'subscribe', login: 'studio', name: 'Studio', subscribed: true })).toBe('Subscription for Studio')
  expect(purchaseTitle({ kind: 'subscribe', login: 'studio', name: 'Studio', subscribed: 'unknown' })).toBe('Subscription for Studio')
  expect(purchaseTitle({ kind: 'gift', login: 'studio', name: 'Studio' })).toBe('Gift a Sub to Studio')
  expect(purchaseTitle({ kind: 'gift', login: 'studio' })).toBe('Gift a Sub to studio')
  expect(purchaseTitle({ kind: 'bits' })).toBe('Get Bits')
})

const makeSession = (url: string, matches: string[], steps = 1) => {
  let step = 0
  const goto = vi.fn(async () => {})
  const frame = {
    goto,
    currentUrl: async () => url,
    url: () => url,
    locator: (selector: string) => {
      const hit = matches.some(token => selector.split(',').some(part => {
        const prefix = part.match(/\[data-a-target\^="([^"]+)"\]/)?.[1]
        return prefix ? token.startsWith(prefix) : part.includes(token)
      }))
      return {
        count: async () => hit && step >= steps ? 1 : 0,
        first: () => ({ isVisible: async () => hit && step >= steps }),
      }
    },
  } as unknown as Frame
  const attach = vi.fn(async () => {
    const tick = setInterval(() => { step++ }, 1)
    tick.unref?.()
    return frame
  })
  const controller = new AbortController()
  const session: Session = {
    backend: 'native',
    signal: controller.signal,
    attach,
    disconnect: () => controller.abort(),
    signOut: async () => true,
  }
  return { session, goto, attach }
}

it('attaches subscribe, gift and bits pages without requesting extra clicks or permissions', async () => {
  const ready = vi.fn()
  const close = vi.fn()
  const sub = makeSession('https://www.twitch.tv/subs/studio', ['sub-modal'], 0)
  expect(await openPurchase(sub.session, {} as HTMLIFrameElement, { kind: 'subscribe', login: 'studio' }, new AbortController().signal, ready, close)).toBe('open')
  expect(sub.goto).toHaveBeenCalledWith('https://www.twitch.tv/subs/studio?no-mobile-redirect=true', { waitUntil: 'commit', timeout: 25_000 })
  expect(ready).toHaveBeenCalledTimes(1)

  const gift = makeSession('https://www.twitch.tv/subs/studio?gift=true', ['gift-button-1'], 0)
  expect(await openPurchase(gift.session, {} as HTMLIFrameElement, { kind: 'gift', login: 'studio' }, new AbortController().signal, ready, close)).toBe('open')
  expect(gift.goto).toHaveBeenCalledWith('https://www.twitch.tv/subs/studio?gift=true&no-mobile-redirect=true', { waitUntil: 'commit', timeout: 25_000 })

  const giftOneClick = makeSession('https://www.twitch.tv/subs/studio?gift=true', ['gift-button-oneclick-1'], 0)
  expect(await openPurchase(giftOneClick.session, {} as HTMLIFrameElement, { kind: 'gift', login: 'studio' }, new AbortController().signal, ready, close)).toBe('open')
  expect(giftOneClick.goto).toHaveBeenCalledWith('https://www.twitch.tv/subs/studio?gift=true&no-mobile-redirect=true', { waitUntil: 'commit', timeout: 25_000 })

  const bits = makeSession('https://www.twitch.tv/bits', ['bits-buy-card'], 0)
  expect(await openPurchase(bits.session, {} as HTMLIFrameElement, { kind: 'bits' }, new AbortController().signal, ready, close)).toBe('open')
  expect(bits.goto).toHaveBeenCalledWith('https://www.twitch.tv/bits?no-mobile-redirect=true', { waitUntil: 'commit', timeout: 25_000 })
})

it('reports guest when Twitch shows a login gate and accepts main-region fallback after settling', async () => {
  const ready = vi.fn()
  const guest = makeSession('https://www.twitch.tv/login', ['login-button'], 0)
  expect(await openPurchase(guest.session, {} as HTMLIFrameElement, { kind: 'subscribe', login: 'studio' }, new AbortController().signal, ready, vi.fn())).toBe('guest')
  expect(ready).not.toHaveBeenCalled()

  vi.useFakeTimers()
  const fallback = makeSession('https://www.twitch.tv/subs/studio', ['main'], 0)
  const pending = openPurchase(fallback.session, {} as HTMLIFrameElement, { kind: 'subscribe', login: 'studio' }, new AbortController().signal, ready, vi.fn())
  await vi.advanceTimersByTimeAsync(2800)
  expect(await pending).toBe('open')
  expect(ready).toHaveBeenCalledTimes(1)
  vi.useRealTimers()
})

it('detects subscribed vs unsubscribed states from explicit Twitch /subs DOM signals', () => {
  const base = { hasManage: false, hasUpgradeNotice: false, hasUpdateCta: false, hasTier1Button: false }
  expect(parseSubscriptionState({ ...base, hasManage: true, hasUpgradeNotice: true, hasUpdateCta: true })).toBe(true)
  expect(parseSubscriptionState({ ...base, hasUpgradeNotice: true })).toBe(true)
  expect(parseSubscriptionState({ ...base, hasManage: true })).toBe(true)
  expect(parseSubscriptionState({ ...base, hasTier1Button: true })).toBe(false)
  expect(parseSubscriptionState(base)).toBeUndefined()
  expect(parseSubscriptionState({ ...base, hasManage: true, hasTier1Button: true })).toBeUndefined()
})

it('waits for viewer controls that arrive several seconds after the subscription modal', async () => {
  vi.useFakeTimers()
  const remove = vi.fn()
  vi.stubGlobal('document', { createElement: () => ({ remove }), body: { append: vi.fn() } })
  try {
    const { session } = makeSession('https://www.twitch.tv/subs/studio', [], 0)
    const started = Date.now()
    session.attach = async () => ({
      goto: async () => {},
      currentUrl: async () => 'https://www.twitch.tv/subs/studio',
      requestPermissions: async () => [{ allow: true }],
      locator: (selector: string) => {
        const shown = selector === '[data-a-target="sub-modal"]' ||
          (selector.includes('Manage your') && Date.now() - started >= 6000)
        return { count: async () => Number(shown), first: () => ({ isVisible: async () => shown }) }
      },
    } as unknown as Frame)
    const result = subscriptionStatus(session, 'studio', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await result).toBe(true)
    expect(remove).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
