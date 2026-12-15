import type { Frame } from '@fkn/lib'
import { directoryFrame, frameTask, lacksCurrentUrl, type Session } from './auth'
import { accountRail, type AccountRail } from './following'
import { delay } from './delay'
import { desktopTwitch, targetOf } from './routes'
import { twitchHistory } from './chat/recent'
import type { ChatMessage } from './chat/irc'

export const levels = {
  personalized: 'Personalized',
  always: 'Always',
  live: 'Go Live Only',
  off: 'Off',
} as const

export type NotificationLevel = keyof typeof levels
export type Relationship = { following: boolean, notifications?: NotificationLevel }
export type Balances = { bits?: string, points?: string, recent?: ChatMessage[] }
export type ChannelAction = 'read' | 'follow' | 'unfollow' | 'notifications' | NotificationLevel
export type SubscriptionSignals = {
  hasManage: boolean
  hasUpgradeNotice: boolean
  hasUpdateCta: boolean
  hasTier1Button: boolean
}

const site = 'https://www.twitch.tv'
const listPath = '/directory/following/channels'
const modes = Object.keys(levels) as NotificationLevel[]
const labels: Record<NotificationLevel, string> = {
  personalized: 'Receive personalized notifications',
  always: 'Always receive notifications',
  live: 'Only receive Go Live notifications',
  off: 'Turn notifications off',
}
const reads = { reason: 'Show your follow and channel notification settings, subscription status, balances and recent chat', timeout: 1600 }

/** Keep only the numeric labels displayed beside the chat editor. Never open a transaction. */
export const balanceText = (value: string) =>
  /^\d[\d,.\u00a0 ]{0,12}[kmb]?$/i.test(value.trim()) ? value.trim() : undefined

/** Confirm active or unsubscribed state only from explicit opposing controls on `/subs/<login>`. */
export const parseSubscriptionState = (s: SubscriptionSignals): boolean | undefined => {
  const positive = s.hasManage || s.hasUpgradeNotice || s.hasUpdateCta
  if (positive !== s.hasTier1Button) return positive
}

const readSubscription = async (frame: Frame, login: string, signal: AbortSignal): Promise<boolean | undefined> => {
  const path = '/subs/' + login
  signal.throwIfAborted()
  await frame.goto(desktopTwitch(site + path), { waitUntil: 'commit', timeout: 10_000 })
  await checkPage(frame, path, signal)
  // The modal can show only the higher tiers for several seconds before the account controls arrive.
  const result = await waitFor(signal, 30, async () => {
    if (await frame.locator('[data-a-target="passport-login-button"], [data-a-target="login-button"]').count()) return null
    if (!await visible(frame, '[data-a-target="sub-modal"]')) return
    const [hasManage, hasUpgradeNotice, hasUpdateCta, hasTier1Button] = await Promise.all([
      visible(frame, '[data-a-target="sub-modal"] button[aria-label^="Manage your " i][aria-label*="subscription" i]'),
      visible(frame, '[data-a-target="sub-modal"] [data-test-selector="upgrade-subscription-text__tier-upgrade-pay-immediately"]'),
      visible(frame, '[data-a-target="sub-modal"] button[data-test-selector="subscribe-button__subscribe-tier-button"][aria-label^="Update Subscription" i]'),
      visible(frame, '[data-a-target="sub-modal"] [data-a-target="subscribe-button-tier-1000"]'),
    ])
    return parseSubscriptionState({
      hasManage, hasUpgradeNotice, hasUpdateCta, hasTier1Button,
    })
  })
  await checkPage(frame, path, signal)
  return typeof result === 'boolean' ? result : undefined
}

const readBalances = async (frame: Frame, login: string, signal: AbortSignal) => {
  const path = '/popout/' + login + '/chat'
  signal.throwIfAborted()
  await frame.goto(site + path + '?popout=', { waitUntil: 'commit', timeout: 7500 })
  await checkPage(frame, path, signal)
  const read = async (selector: string) => {
    const item = frame.locator('button [data-test-selector="' + selector + '-balance-string"]')
    if (await item.count({ timeout: 800 }) !== 1) return
    return balanceText(await item.first().textContent({ timeout: 1000, reason: 'Show your current chat balances' }))
  }
  // The two indicators mount independently. Give the second one a chance to arrive on
  // slower channels and keep the verified first label if only one balance is available.
  let partial: Balances | undefined
  let first = 0
  const complete = await waitFor(signal, 12, async () => {
    const [bits, points] = await Promise.all([read('bits'), read('copo')])
    if (await frame.locator('[data-a-target="passport-login-button"], [data-a-target="login-button"]').count()) return {}
    if (!bits && !points) return
    if (bits && points) return { bits, points }
    if (!partial) first = performance.now()
    partial = { bits, points }
    if (performance.now() - first >= 800) return partial
  })
  await checkPage(frame, path, signal)
  if (await frame.locator('[data-a-target="passport-login-button"], [data-a-target="login-button"]').count()) return
  const recent = await twitchHistory(frame, signal).catch(() => [])
  await checkPage(frame, path, signal)
  return { ...(complete ?? partial), recent }
}

const authorise = async (frame: Frame, category: 'storage' | 'interaction', reason: string, signal: AbortSignal) => {
  signal.throwIfAborted()
  const [grant] = await frame.requestPermissions([{ category, reason }])
  signal.throwIfAborted()
  if (!grant?.allow) throw Object.assign(Error('Permission declined.'), { status: 403, category })
}

const visible = async (frame: Frame, selector: string) => {
  const locator = frame.locator(selector)
  return await locator.count({ timeout: 1400 }) === 1 && locator.first().isVisible({ timeout: 1400 })
}

/** The Twitch card has one channel anchor and exactly one of two opposite controls. Never infer a negative. */
const relation = async (frame: Frame, root: string) => {
  const [yes, no] = await Promise.all([
    visible(frame, root + ' button[data-a-target="unfollow-button"]'),
    visible(frame, root + ' button[data-a-target="follow-button"]'),
  ])
  return yes === no ? undefined : yes
}

const checkPage = async (frame: Frame, path: string, signal: AbortSignal) => {
  signal.throwIfAborted()
  let url: URL | undefined
  try {
    url = new URL(await frame.currentUrl())
  } catch (error) {
    // Older extensions only identify the host. The scoped channel link remains mandatory.
    if (!lacksCurrentUrl(error)) throw error
    if (URL.parse(frame.url())?.origin !== site) throw Error('Wrong site.')
  }
  signal.throwIfAborted()
  if (url && /^\/(login|signup)(\/|$)/.test(url.pathname)) throw Object.assign(Error('Signed out.'), { status: 401 })
  if (url && (url.origin !== site || url.pathname.replace(/\/$/, '').toLowerCase() !== path)) throw Error('Wrong channel.')
}

const waitFor = async <T>(signal: AbortSignal, times: number, read: () => Promise<T | undefined>) => {
  for (let i = 0; i < times; i++) {
    if (i) await delay(i < 4 ? 150 : 350, signal)
    signal.throwIfAborted()
    const value = await read()
    signal.throwIfAborted()
    if (value !== undefined) return value
  }
}

/** Read accessible labels first. Some Twitch cards render only a bell icon until the menu opens. */
export const bellState = (title: string | null, path: string | null): NotificationLevel | undefined => {
  for (const key of modes) {
    if (title === labels[key] || title === levels[key]) return key
  }
  if (!path) return
  // Treat changed artwork as unknown. A user-opened menu supplies authoritative aria-pressed values.
  if (path.length === 237 && path.startsWith('M21 15v2h-2.586')) return 'off'
  if (path.length === 442 && path.startsWith('M15 19a3 3')) return 'personalized'
  if (path.startsWith('M3 17h18v-2a4.619 ')) {
    if (path.length === 119) return 'always'
    if (path.length === 245) return 'live'
  }
}

const readBell = async (frame: Frame, selector: string) => {
  if (!await visible(frame, selector)) return
  const title = await frame.locator(selector).first().getAttribute('title', reads)
  const path = frame.locator(selector + ' svg path')
  const shape = await path.count() ? await path.first().getAttribute('d', reads) : null
  return bellState(title, shape)
}

const option = (mode: NotificationLevel) => 'button[aria-pressed][aria-label="' + labels[mode] + '" i]'
const selectedMode = async (frame: Frame) => {
  const selected = await Promise.all(modes.map(mode => visible(frame, option(mode) + '[aria-pressed="true"]')))
  return selected.filter(Boolean).length === 1 ? modes[selected.indexOf(true)] : undefined
}

const selectNotifications = async (frame: Frame, selector: string, action: 'notifications' | NotificationLevel, signal: AbortSignal) => {
  const reason = action === 'notifications' ? 'Show your notification setting' : 'Update notifications for this channel'
  await authorise(frame, 'interaction', reason, signal)
  const expanded = selector + '[aria-expanded="true"]'
  const open = async () => {
    await checkPage(frame, listPath, signal)
    if (!await visible(frame, expanded)) {
      const trigger = selector + '[aria-expanded="false"]'
      if (!await visible(frame, trigger)) throw Error('Notification settings unavailable.')
      signal.throwIfAborted()
      await frame.locator(trigger).first().click({ reason, timeout: 2400 })
    }
    return waitFor(signal, 10, async () => await visible(frame, expanded) ? selectedMode(frame) : undefined)
  }
  const before = await open()
  if (!before) throw Error('No confirmed selection.')
  if (action === 'notifications' || before === action) return before
  // Twitch mounts this menu at the document root. Only act while the exact channel's trigger is open.
  const choice = option(action) + '[aria-pressed="false"]'
  await checkPage(frame, listPath, signal)
  if (!await visible(frame, expanded) || !await visible(frame, choice)) throw Error('Option unavailable.')
  signal.throwIfAborted()
  await frame.locator(choice).first().click({ reason, timeout: 2400 })
  // Twitch can change the icon optimistically, then roll it back when the request fails.
  await delay(600, signal)
  const verified = await waitFor(signal, 8, async () => {
    if (await visible(frame, expanded)) return await selectedMode(frame) === action ? action : undefined
    return await readBell(frame, selector) === action ? action : undefined
  })
  if (!verified && await open() !== action) throw Error('Update not confirmed.')
  return action
}

const unfollowConfirmation = '[role="alertdialog"] button[data-a-target="modal-unfollow-button"], ' +
  '[role="dialog"] button:is([data-a-target="unfollow-confirmation-button"], [data-test-selector="unfollow-confirmation-button"])'

const setFollowing = async (frame: Frame, path: string, root: string, desired: boolean, signal: AbortSignal) => {
  const reason = desired ? 'Follow this channel' : 'Unfollow this channel'
  await authorise(frame, 'interaction', reason, signal)
  await checkPage(frame, path, signal)
  const current = await relation(frame, root)
  if (current === desired) return
  if (current == null) throw Error('Follow status unknown.')
  // Twitch mounts the confirmation outside the channel card. Never accept an existing prompt.
  if (!desired && await frame.locator(unfollowConfirmation).count()) throw Error('Unexpected confirmation.')
  const control = root + ' button[data-a-target="' + (desired ? 'follow' : 'unfollow') + '-button"]:not(:disabled)'
  signal.throwIfAborted()
  await frame.locator(control).click({ reason, timeout: 2500 })
  let confirmed = false
  const changed = await waitFor(signal, 18, async () => {
    if (await relation(frame, root) === desired) return true
    if (!desired && !confirmed && await visible(frame, unfollowConfirmation) && await frame.locator(root).count() === 1) {
      await checkPage(frame, path, signal)
      confirmed = true
      await frame.locator(unfollowConfirmation).click({ reason, timeout: 2200 })
    }
  })
  if (changed) {
    await delay(600, signal)
    await checkPage(frame, path, signal)
    if (await relation(frame, root) === desired) return
  }
  throw Error('Follow change not confirmed.')
}

/** Advance through small batches until the bell appears, the grid settles or the time budget expires. */
const findBell = async (frame: Frame, iframe: HTMLIFrameElement, selector: string, signal: AbortSignal) => {
  const cards = frame.locator('main .user-card')
  const deadline = performance.now() + 5000
  const width = iframe.clientWidth
  let height = 1200
  let last = 0
  let idle = 0
  for (let step = 0; step < 60 && performance.now() < deadline; step++) {
    signal.throwIfAborted()
    if (await visible(frame, selector)) return true
    const count = await cards.count({ timeout: 1000 })
    idle = count > last ? 0 : idle + 1
    if (idle >= 14) break
    last = count
    // Advance by about two rows as batches arrive. A full first page can span several viewports.
    height = Math.min(20_000, height + (idle > 2 ? 2000 : 400))
    iframe.style.height = height + 'px'
    // IntersectionObserver clips the directory to the outer viewport, even in a taller frame.
    iframe.style.transformOrigin = 'top left'
    iframe.style.transform = 'scale(' + Math.min(1, innerWidth / width, innerHeight / height) + ')'
    await delay(90, signal)
  }
  return visible(frame, selector)
}

// A channel read and a deferred chat read each own their document and permission check.
const withChannelFrame = async <T>(session: Session, cancel: AbortSignal,
  read: (frame: Frame, iframe: HTMLIFrameElement, signal: AbortSignal) => Promise<T>) => {
  const closed = new AbortController()
  const signal = AbortSignal.any([cancel, session.signal, closed.signal, AbortSignal.timeout(45_000)])
  signal.throwIfAborted()
  const iframe = directoryFrame('Channel controls')
  try {
    return await frameTask(signal, async () => {
      const frame = await session.attach(iframe, () => closed.abort())
      await authorise(frame, 'storage', reads.reason, signal)
      return read(frame, iframe, signal)
    })
  } finally {
    closed.abort()
    iframe.remove()
  }
}

const waitForReturn = (signal: AbortSignal) => new Promise<void>(resolve => {
  const done = () => {
    document.removeEventListener('visibilitychange', changed)
    signal.removeEventListener('abort', done)
    resolve()
  }
  const changed = () => { if (!document.hidden) done() }
  if (!document.hidden || signal.aborted) return resolve()
  document.addEventListener('visibilitychange', changed)
  signal.addEventListener('abort', done)
})

/** Read the viewer's active subscription status from Twitch's non-checkout `/subs/<login>` view. */
export const subscriptionStatus = async (session: Session, login: string, cancel: AbortSignal) => {
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') throw Error('Invalid channel.')
  return withChannelFrame(session, cancel, (frame, _, signal) => readSubscription(frame, login, signal))
}

/** Use Twitch's non-playing viewer card and followed-channel directory. Never load a channel player here. */
export const channelAction = async (
  session: Session, login: string, action: ChannelAction, cancel: AbortSignal,
  report: (value: Relationship) => void, hydrate: (data: AccountRail) => void,
  chat: {
    allowed: () => boolean
    ready: (value: Relationship) => void
    show: (balances: Balances) => void
    subscribable?: () => boolean
    subscribed?: (value?: boolean) => void
  },
) => {
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') throw Error('Invalid channel.')
  const path = '/popout/' + login + '/viewercard/' + login
  const scope = ':has(a[href="/' + login + '" i])'
  const root = '[data-a-target="viewer-card"]' + scope
  const bell = 'main .user-card' + scope + ' button[aria-expanded][aria-label*="channel notification" i]'
  let deferred = false
  const balances = async (frame: Frame, signal: AbortSignal) => {
    try {
      const amounts = await readBalances(frame, login, signal)
      if (amounts && !signal.aborted) chat.show(amounts)
    } catch { /* Missing balances must not invalidate a confirmed follow or bell. */ }
  }
  const readSub = async (frame: Frame, signal: AbortSignal) => {
    const active = await readSubscription(frame, login, signal).catch(() => undefined)
    if (!signal.aborted) chat.subscribed?.(active)
  }
  const inspect = async (frame: Frame, iframe: HTMLIFrameElement, signal: AbortSignal): Promise<Relationship> => {
    const visit = async (address: string) => {
      signal.throwIfAborted()
      const destination = address === listPath ? desktopTwitch(site + address) : site + address
      await frame.goto(destination, { waitUntil: 'commit', timeout: 16_000 })
      await checkPage(frame, address, signal)
    }
    let followed: boolean | undefined
    if (action === 'read' || action === 'follow' || action === 'unfollow') {
      await visit(path)
      followed = await waitFor(signal, 17, () => relation(frame, root))
      // The card can mount as Follow while Twitch loads the account-specific heart.
      if (followed === false) {
        await delay(500, signal)
        followed = await relation(frame, root)
      }
      if (followed === undefined) throw Error('Follow status unavailable.')
      if (action !== 'read' && (action === 'follow') !== followed) {
        await setFollowing(frame, path, root, !followed, signal)
        followed = !followed
      }
      await checkPage(frame, path, signal)
      if (followed || action !== 'read') report({ following: followed })
      if (action === 'unfollow') return { following: followed }
    }
    await visit(listPath)
    await waitFor(signal, 14, async () => {
      if (await visible(frame, '[data-a-target="login-button"]')) throw Object.assign(Error('Signed out.'), { status: 401 })
      return await frame.locator('main .user-card, main [data-a-target="following-channels-header"]').count() ? true : undefined
    })
    if (action === 'read') {
      const rail = await accountRail(frame, signal)
      const confirmed = rail.follows?.some(row => row.login === login) ||
        await visible(frame, 'main .user-card' + scope + ' button[data-a-target="unfollow-button"]')
      if (confirmed) followed = true
      report({ following: !!followed })
      hydrate(rail)
    }
    const finish = async (state: Relationship) => {
      const wantChat = chat.allowed()
      const wantSub = !!chat.subscribable?.()
      if (action === 'read' && (wantChat || wantSub)) {
        chat.ready(state)
        if (document.hidden) deferred = true
        else {
          if (wantChat) await balances(frame, signal)
          if (chat.subscribable?.()) await readSub(frame, signal)
        }
      }
      return state
    }
    if (followed === false) return finish({ following: false })
    if (action === 'read' && document.hidden && followed && !await visible(frame, bell)) {
      return finish({ following: true })
    }
    if (!await findBell(frame, iframe, bell, signal)) {
      if (followed) return finish({ following: true })
      throw Error('No channel notification control.')
    }
    const notifications = action === 'read' || action === 'follow' ? await readBell(frame, bell)
      : await selectNotifications(frame, bell, action, signal)
    await checkPage(frame, listPath, signal)
    return finish({ following: true, notifications })
  }
  const result = await withChannelFrame(session, cancel, inspect)
  if (deferred) {
    // Hidden tabs can suspend lazy loading. Only reopen the list if the bell was missing.
    const active = AbortSignal.any([session.signal, cancel])
    await waitForReturn(active)
    if (!active.aborted && (chat.allowed() || chat.subscribable?.())) {
      if (result.following && !result.notifications) return withChannelFrame(session, active, inspect)
      await withChannelFrame(session, active, async (frame, _, signal) => {
        if (document.hidden) return
        if (chat.allowed()) await balances(frame, signal)
        if (chat.subscribable?.()) await readSub(frame, signal)
      })
    }
  }
  return result
}
