import type { Frame } from '@fkn/lib'
import { directoryFrame, frameTask, lacksCurrentUrl, type Session } from './auth'
import { accountRail, type AccountRail } from './following'
import { delay } from './delay'
import { desktopTwitch, targetOf } from './routes'
import { accountPath as listPath, accountRequest, DirectoryUnavailable, grant } from './account-requests'
import { readChat, subscriptionFromSelf, type ChatSnapshot } from './chat/account'

export const levels = {
  personalized: 'Personalized',
  always: 'Always',
  live: 'Go Live Only',
  off: 'Off',
} as const

export type NotificationLevel = keyof typeof levels
export type Relationship = { following: boolean, notifications?: NotificationLevel }
export type ChannelAction = 'read' | 'follow' | 'unfollow' | 'notifications' | NotificationLevel
export type SubscriptionSignals = {
  hasManage: boolean
  hasUpgradeNotice: boolean
  hasUpdateCta: boolean
  hasTier1Button: boolean
}

const site = 'https://www.twitch.tv'
const modes = Object.keys(levels) as NotificationLevel[]
const labels: Record<NotificationLevel, string> = {
  personalized: 'Receive personalized notifications',
  always: 'Always receive notifications',
  live: 'Only receive Go Live notifications',
  off: 'Turn notifications off',
}
const reads = { reason: 'Show your follow and channel notification settings, subscription status, balances and recent chat', timeout: 1600 }

/** Confirm active or unsubscribed state only from explicit opposing controls on `/subs/<login>`. */
export const parseSubscriptionState = (s: SubscriptionSignals): boolean | undefined => {
  const positive = s.hasManage || s.hasUpgradeNotice || s.hasUpdateCta
  if (positive !== s.hasTier1Button) return positive
}

const settlePage = async (frame: Frame, path: string, signal: AbortSignal) => {
  // Right after commit, currentUrl() may still briefly report the previous page.
  const settled = await waitFor(signal, 10, async () => {
    try {
      await checkPage(frame, path, signal)
      return true
    } catch (error) {
      if (error && typeof error === 'object' && 'status' in error && error.status === 401) throw error
      if (error instanceof Error && error.message === 'Wrong channel.') return
      throw error
    }
  })
  if (!settled) await checkPage(frame, path, signal)
}

const waitForDirectory = (frame: Frame, signal: AbortSignal) =>
  waitFor(signal, 36, async () => {
    if (await visible(frame, '[data-a-target="login-button"]')) throw Object.assign(Error('Signed out.'), { status: 401 })
    return await visible(frame, '[data-a-target="user-menu-toggle"] img') &&
      await frame.locator('main .user-card, main [data-a-target="following-channels-header"]').count() ? true : undefined
  })

const readSubscription = async (frame: Frame, login: string, signal: AbortSignal): Promise<boolean | undefined> => {
  const path = '/subs/' + login
  signal.throwIfAborted()
  await frame.goto(desktopTwitch(site + path), { waitUntil: 'commit', timeout: 10_000 })
  await settlePage(frame, path, signal)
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

// The player can be active before a background tab ever becomes visible.
// Use only the playback benefit here. Chat, balances and history can wait.
const playbackBenefit = async (frame: Frame, login: string, signal: AbortSignal) => {
  await grant(frame, signal, 'evaluation', 'Check your Twitch subscription for live playback')
  const data = await accountRequest<{
    currentUser?: { id: string }
    user?: { login: string, self?: { subscriptionBenefit?: { id: string } | null } }
  }>(frame, signal, `query TallyPlaybackBenefit($login: String!) {
    currentUser { id }
    user(login: $login) { login self { subscriptionBenefit { id } } }
  }`, { login })
  if (!/^[1-9]\d{0,19}$/.test(data.currentUser?.id ?? '') || data.user?.login !== login) return
  return subscriptionFromSelf(data.user.self)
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
  await grant(frame, signal, 'interaction', reason)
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
  await grant(frame, signal, 'interaction', reason)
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
  try {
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
    return await visible(frame, selector)
  } finally {
    iframe.style.height = ''
    iframe.style.transform = ''
    iframe.style.transformOrigin = ''
  }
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
      await grant(frame, signal, 'storage', reads.reason)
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
    playbackOnly?: () => boolean
    ready: (value: Relationship) => void
    show: (data: ChatSnapshot) => void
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
  const loadChat = async (frame: Frame, signal: AbortSignal): Promise<{ ok: true, following?: boolean, subscribed?: boolean } | { ok: false, denied: boolean }> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await delay(250, signal)
      try {
        const data = await readChat(frame, signal, login)
        if (!signal.aborted && data.avatar) hydrate({ avatar: data.avatar })
        if (!signal.aborted && chat.allowed()) chat.show(data)
        return { ok: true, following: data.following, subscribed: data.subscribed }
      } catch (error) {
        if (error instanceof DirectoryUnavailable && attempt < 2 && !signal.aborted) continue
        const denied = error instanceof Error && (error.name === 'PermissionDeniedError' || ('status' in error && error.status === 403))
        return { ok: false, denied }
      }
    }
    return { ok: false, denied: false }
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
      await settlePage(frame, address, signal)
    }
    const readViewerCard = async () => {
      await visit(path)
      let state = await waitFor(signal, 22, () => relation(frame, root))
      // The card can mount as Follow while Twitch loads the account-specific heart.
      if (state === false) {
        await delay(500, signal)
        state = await relation(frame, root)
      }
      return state
    }
    if (action !== 'read') {
      let followed: boolean | undefined
      if (action === 'follow' || action === 'unfollow') {
        followed = await readViewerCard()
        if (followed === undefined) throw Error('Follow status unavailable.')
        if ((action === 'follow') !== followed) {
          await setFollowing(frame, path, root, !followed, signal)
          followed = !followed
        }
        await checkPage(frame, path, signal)
        report({ following: followed })
        if (action === 'unfollow') return { following: followed }
      }
      await visit(listPath)
      await waitForDirectory(frame, signal)
      if (!await findBell(frame, iframe, bell, signal)) {
        if (followed) return { following: true }
        throw Error('No channel notification control.')
      }
      const notifications = action === 'follow' ? await readBell(frame, bell)
        : await selectNotifications(frame, bell, action, signal)
      await checkPage(frame, listPath, signal)
      return { following: true, notifications }
    }
    await visit(listPath)
    const ready = await waitForDirectory(frame, signal)
    let chatDone = false
    let subFromChat: boolean | undefined
    let onList = true
    const runChat = async () => {
      const meta = await loadChat(frame, signal)
      if (meta.ok || meta.denied) chatDone = true
      if (meta.ok) {
        subFromChat = meta.subscribed
        if (typeof subFromChat === 'boolean' && !signal.aborted) chat.subscribed?.(subFromChat)
      }
      return meta
    }
    // The directory's avatar, channel rows and lazy notification controls
    // can load after the first commercial. The same frame already has the
    // signed-in query client, so don't queue the playback decision behind them.
    const readBenefit = async () => {
      if (!ready) return
      if (chat.playbackOnly?.()) {
        subFromChat = await playbackBenefit(frame, login, signal).catch(() => undefined)
        signal.throwIfAborted()
        if (typeof subFromChat === 'boolean') chat.subscribed?.(subFromChat)
      } else if (!document.hidden && chat.allowed()) return runChat()
    }
    const [initialRail, meta] = await Promise.all([accountRail(frame, signal), readBenefit()])
    let rail = initialRail
    hydrate(rail)
    const confirmed = rail.follows?.some(row => row.login === login) ||
      await visible(frame, 'main .user-card' + scope + ' button[data-a-target="unfollow-button"]')
    let followed = confirmed ? true : meta?.ok ? meta.following : undefined
    if (typeof followed === 'boolean') report({ following: followed })
    const reportSubscription = async () => {
      if (typeof subFromChat === 'boolean') return
      if (chat.subscribable?.()) await readSub(frame, signal)
    }
    const ensureList = async () => {
      if (onList) return
      await visit(listPath)
      await waitForDirectory(frame, signal)
      onList = true
      if (!rail.avatar || !rail.follows) {
        rail = await accountRail(frame, signal)
        hydrate(rail)
      }
    }
    const finish = async (state: Relationship) => {
      const wantChat = chat.allowed()
      const wantSub = !!chat.subscribable?.()
      if (wantChat || wantSub) {
        chat.ready(state)
        if (document.hidden) deferred = true
        else {
          if (wantChat && !chatDone) {
            await ensureList()
            await runChat()
          }
          await reportSubscription()
        }
      }
      return state
    }
    if (followed === undefined) {
      onList = false
      followed = await readViewerCard()
      if (followed === undefined) {
        if (!document.hidden) await reportSubscription()
        throw Error('Follow status unavailable.')
      }
      await checkPage(frame, path, signal)
      report({ following: followed })
    }
    if (followed === false) return finish({ following: false })
    if (document.hidden && !onList) return finish({ following: true })
    await ensureList()
    if (document.hidden && !await visible(frame, bell)) return finish({ following: true })
    if (!await findBell(frame, iframe, bell, signal)) return finish({ following: true })
    const notifications = await readBell(frame, bell)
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
        let subFromChat: boolean | undefined
        if (chat.allowed()) {
          await frame.goto(desktopTwitch(site + listPath), { waitUntil: 'commit', timeout: 12_000 })
          await waitFor(signal, 22, () => visible(frame, '[data-a-target="user-menu-toggle"] img').then(ok => ok || undefined))
          if (chat.allowed()) {
            const meta = await loadChat(frame, signal)
            if (meta.ok) subFromChat = meta.subscribed
          }
        }
        if (typeof subFromChat === 'boolean') {
          if (!signal.aborted) chat.subscribed?.(subFromChat)
        } else if (chat.subscribable?.()) await readSub(frame, signal)
      })
    }
  }
  return result
}
