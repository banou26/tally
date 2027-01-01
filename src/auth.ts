import type { Frame } from '@fkn/lib'
import type platform from './platform'
import { delay } from './delay'
import { desktopTwitch } from './routes'

export type Backend = 'native' | 'cloud'
type Client = typeof platform & { backend: Backend }

const twitch = 'https://www.twitch.tv'
const login = twitch + '/login'
const signedOut = '[data-a-target="login-button"], [data-a-target="signup-button"], [data-a-target="passport-login-button"]'
const menu = '[data-a-target="user-menu-toggle"]'
const avatar = menu + ' img'
// Twitch draws this one control as Log Out for an account and as Log In for a guest.
const logOut = '[data-a-target="dropdown-logout"]'
const leaving = 'Log out of Twitch'

/** FKN Desktop announces the extension's bridge too. Before 0.1.0-alpha.3 its own frames
 * could neither read Twitch's texts nor press its buttons. */
export const nativeFrames = (client: typeof platform) =>
  client.supportsOperation(client.readExtensionHandshake(), 'textContent')

/** Choose one account backend before attaching any Twitch page. A refusal never changes that choice. */
export const accountClient = async (restore: Backend | undefined, signal: AbortSignal): Promise<Client | undefined> => {
  const client = (await import('./platform')).default
  signal.throwIfAborted()
  // Restoring must never silently switch Twitch accounts when extension availability changes.
  if (restore === 'cloud') {
    const resolved: Client = { ...client, backend: 'cloud' }
    rememberHost(resolved)
    return resolved
  }
  // The extension announces itself after the page starts. FKN's own wait allows it two seconds.
  const patience = 2000 - performance.now()
  if (!client.isExtensionExposed() && patience > 0) {
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        client.extensionEvents.removeEventListener('statuschange', changed)
        resolve()
      }
      const changed = () => { if (client.isExtensionExposed()) done() }
      const timer = setTimeout(done, patience)
      client.extensionEvents.addEventListener('statuschange', changed)
      signal.addEventListener('abort', done, { once: true })
    })
    signal.throwIfAborted()
  }
  if (nativeFrames(client)) {
    const resolved: Client = { ...client, backend: 'native' }
    rememberHost(resolved)
    return resolved
  }
  if (restore) return undefined
  const resolved: Client = { ...client, backend: 'cloud' }
  rememberHost(resolved)
  return resolved
}

const visible = async (frame: Frame, selector: string) => {
  const match = frame.locator(selector)
  return await match.count({ timeout: 1000 }) > 0 && match.first().isVisible({ timeout: 1000 })
}

/** Extensions before 0.1.65 identify the missing operation separately from denied or failed reads. */
export const lacksCurrentUrl = (error: unknown) => error instanceof Error &&
  error.name === 'ExtensionOperationUnsupportedError' && 'operation' in error && error.operation === 'currentUrl'

type AccountFrame = Frame & { ended?: () => boolean }

/** The menu exists for guests too. Only Twitch's signed-in avatar can confirm an account. */
export const accountStatus = async (frame: AccountFrame) => {
  if (await visible(frame, signedOut)) return 'guest'
  if (!await visible(frame, avatar)) return frame.ended?.() ? 'guest' : 'pending'
  try {
    const url = URL.parse(await frame.currentUrl())
    return url?.origin === twitch && !/^\/(login|signup)(\/|$)/.test(url.pathname) ? 'connected' : 'pending'
  } catch (error) {
    if (!lacksCurrentUrl(error)) throw error
    // Through extension 0.1.64, url() identifies the requested host only. FKN scopes the live
    // locators to that host. Twitch's navigation distinguishes the main app from its login page.
    return URL.parse(frame.url())?.origin === twitch && await visible(frame, 'nav a[href="/directory"]')
      ? 'connected' : 'pending'
  }
}

/** One read after a short wait. Twitch may replace the document between the two checks, which reads as pending. */
const nextStatus = async (client: Client, frame: Frame, active: AbortSignal, wait = 600) => {
  await delay(wait, active)
  try {
    const state = await accountStatus(frame)
    active.throwIfAborted()
    return state
  } catch (error) {
    active.throwIfAborted()
    if (client.isPermissionDenied(error) || client.isLocatorInvalid(error) || client.isLocatorUnsupported(error)) throw error
    return 'pending'
  }
}

const mainSite = ['www.twitch.tv']
const signInRequests = [
  { category: 'storage', hosts: mainSite, reason: 'Show your Twitch profile, followed channels and videos' },
  { category: 'interaction', hosts: mainSite, reason: 'Follow channels, change notifications, use chat and claim free Channel Points and Drops' },
  { category: 'evaluation', hosts: mainSite, reason: 'Use your Twitch account for chat, clips, Drops, subscriber playback and the broadcast timeline' },
] as const
type Access = typeof signInRequests[number]['category']

// FKN asks again after Not now. Remember only which automatic requests to skip. FKN checks every actual use.
const declinedInTab = new Set<string>()
const accessKey = (backend: Backend, category: Access) => 'tally.declined.' + backend + '.' + category
const declinedAccess = ({ backend }: { backend: Backend }, category: Access) => {
  const key = accessKey(backend, category)
  if (declinedInTab.has(key)) return true
  try { return localStorage.getItem(key) === '1' } catch { return false }
}
const rememberAccess = (backend: Backend, category: Access, allow: boolean) => {
  const key = accessKey(backend, category)
  declinedInTab.delete(key)
  try {
    if (allow) localStorage.removeItem(key)
    else localStorage.setItem(key, '1')
  } catch {
    if (!allow) declinedInTab.add(key)
  }
}

/** A bonus claim needs all three categories and can start on a timer. */
export const accessPaused = (session: Session) => signInRequests.some(({ category }) => declinedAccess(session, category))

/** A press of Retry lets the next read ask FKN again. It grants nothing on its own. */
export const retryAccess = (session: Session | undefined, ...categories: Access[]) => {
  if (!session || session.signal.aborted) return
  for (const category of categories) rememberAccess(session.backend, category, true)
}

/** This host opens a site signed out until the viewer allows Network for that exact host (FKN Desktop, extension 0.1.82+). */
export const asksForHosts = (client: Client) => client.backend === 'native' && client.requiresNetworkForFrameSignIn()

/** FKN Desktop announces `signedOutFrames` without the browser extension's shell carrier (`carryRequests`). */
export const isDesktop = (client: Client) => {
  if (!asksForHosts(client)) return false
  const host = client.readExtensionHandshake?.()
  return host?.status !== 'ok' || !client.supportsOperation(host, 'carryRequests')
}

const questions = new Set<object>()
let answered = 0
/** The viewer may take any time to answer. Tally's own limits stand still until then, or until nobody waits for the answer:
 * the question of a frame that is gone may never get one. */
export const ask = async <T>(question: Promise<T>, signal: AbortSignal) => {
  const open = {}
  const end = () => { if (questions.delete(open)) answered = performance.now() }
  if (!signal.aborted) questions.add(open)
  signal.addEventListener('abort', end, { once: true })
  try { return await question } finally {
    end()
    signal.removeEventListener('abort', end)
  }
}
/** FKN Desktop hides Tally under a question, and shows it again shortly before it hands over the answer. */
export const asking = () => questions.size > 0

let refusalHost: 'desktop' | 'extension' | undefined
const rememberHost = (client: Client) => {
  refusalHost = isDesktop(client) ? 'desktop' : asksForHosts(client) ? 'extension' : undefined
}
/** Whether the viewer lets Tally open these hosts as them. After a no, Twitch would look like a guest's. */
export const permitted = async (client: Client, signal: AbortSignal, hosts = mainSite, reason?: string) => {
  rememberHost(client)
  if (!asksForHosts(client)) return true
  const [grant] = await ask(client.askPermissions([{ category: 'network', hosts, reason }]), signal)
  return !!grant?.allow
}

/** Desktop needs permission to open a signed-in page first. Only a sign-in initiated by the viewer can ask for all three permissions. */
export const signInAccess = async (client: Client, signal: AbortSignal, reconnect: boolean) => {
  if (reconnect && declinedAccess(client, 'storage')) return false
  if (!await permitted(client, signal)) return false
  signal.throwIfAborted()
  if (reconnect) return true
  const request = client.backend === 'cloud' ? client.askCloudPermissions : client.askPermissions
  const grants = await ask(request([...signInRequests]), signal)
  signal.throwIfAborted()
  for (const [index, { category }] of signInRequests.entries()) {
    rememberAccess(client.backend, category, !!grants[index]?.allow)
  }
  return !!grants[0]?.allow
}

// A grant for the Creator Dashboard or an embedded widget has its own scope.
const accountFrames = new WeakMap<Frame, { backend: Backend, automatic: boolean }>()

/** One permission on an attached page. */
export const allowed = async (frame: Frame, signal: AbortSignal, category: Access, reason: string) => {
  const scope = accountFrames.get(frame)
  if (scope?.automatic && declinedAccess(scope, category)) return false
  const [grant] = await ask(frame.requestPermissions([{ category, reason }]), signal)
  // Removing a frame can close its card with a no, without an answer from the viewer.
  if (!signal.aborted && scope && (!scope.automatic || !grant?.allow)) {
    rememberAccess(scope.backend, category, !!grant?.allow)
  }
  return !!grant?.allow
}

/** FKN Desktop keeps a no until it closes. The browser extension keeps refusals in its toolbar popup. */
export const refusal = (text = 'Twitch access declined.') =>
  refusalHost === 'desktop' ? text + ' If FKN Desktop no longer asks, restart it.'
    : refusalHost === 'extension' ? text + ' If FKN Extension no longer asks, clear the refusal in its toolbar popup.'
      : text

/** Twitch sign-in and account requests must stay on the same attached browser session.
 * A `guest` has not signed in to Tally, so the page gets no copy of a sign-in. */
export const attach = async (
  client: Client, iframe: HTMLIFrameElement, onClose?: () => void, hosts = mainSite, guest = false, noSignIn = false,
): Promise<AccountFrame> => {
  rememberHost(client)
  const options = { iframe, domains: hosts, onClose }
  if (client.backend === 'cloud') return client.cloudLogin({ ...options, cookies: 'persistent' })
  const frame = await client.attachFrame({ ...options, cookies: 'native', ...(noSignIn ? { signIn: false as const } : {}) })
  if (guest || isDesktop(client)) return frame
  let loads = 0
  iframe.onload = () => { loads++ }
  return {
    ...frame,
    // Twitch's sign-in belongs to twitch.tv. A browser that keeps cookies per site sends only the extension's copy, which
    // covers the hosts named for this navigation, never their parent. Named for the attachment, it would be a new question.
    goto: (url, to) => {
      loads = 0
      return frame.goto(url, { ...to, domains: [...to?.domains ?? [], 'twitch.tv'] })
    },
    // Twitch's page removes the cookies of an ended session and loads itself again. It cannot remove the copy, so a third load
    // without an account means a guest.
    ended: () => loads > 2,
  }
}

/** Give Twitch desktop dimensions for a short read. The caller removes this document on completion. */
export const directoryFrame = (title: string) => {
  const frame = document.createElement('iframe')
  frame.title = title
  frame.inert = true
  frame.tabIndex = -1
  frame.referrerPolicy = 'no-referrer'
  frame.className = 'catalog-source'
  frame.allow = "autoplay 'none'"
  document.body.append(frame)
  return frame
}

/** An interrupted frame operation may never settle. Let its owner remove the frame immediately. */
export const frameTask = async <T>(signal: AbortSignal, run: () => Promise<T>) => {
  signal.throwIfAborted()
  const { promise, reject } = Promise.withResolvers<never>()
  const stop = () => reject(signal.reason)
  signal.addEventListener('abort', stop, { once: true })
  try {
    return await Promise.race([promise, run()])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** Give up on work that takes too long. The time begins again with each answer of the viewer, and never ends under a question. */
export const bounded = async <T>(signal: AbortSignal, ms: number, run: (active: AbortSignal) => Promise<T>) => {
  const late = new AbortController()
  const active = AbortSignal.any([signal, late.signal])
  const check = () => {
    const rest = questions.size ? ms : answered + ms - performance.now()
    if (rest > 0) timer = setTimeout(check, rest)
    else late.abort(new DOMException('Time is up.', 'TimeoutError'))
  }
  let timer = setTimeout(check, ms)
  try { return await frameTask(active, () => run(active)) } finally { clearTimeout(timer) }
}

/** Authenticate through Twitch's own page. A reconnect only checks the existing session and never asks for sign-in. */
export const connect = async (client: Client, iframe: HTMLIFrameElement, signal: AbortSignal, reconnect = false, signup = false) => {
  const closed = new AbortController()
  const active = AbortSignal.any([signal, closed.signal, AbortSignal.timeout(reconnect ? 18_000 : 600_000)])
  return frameTask(active, async () => {
    const frame = await attach(client, iframe, () => closed.abort(), mainSite, !reconnect)
    active.throwIfAborted()
    const destination = reconnect ? desktopTwitch(twitch + '/directory') : signup ? twitch + '/signup' : login
    await frame.goto(destination, { waitUntil: 'commit', timeout: 15_000 })
    while (true) {
      const state = await nextStatus(client, frame, active, reconnect ? 250 : 600)
      if (state === 'connected') {
        // The caller removes this frame at once, and an inline cloud frame commits nothing on removal.
        // A flush FKN cannot answer leaves the sign-in as it was before this call existed.
        if (client.backend === 'cloud' && !reconnect) await frame.flushCookies().catch(() => {})
        return twitchSession(client)
      }
      if (reconnect && state === 'guest') return
    }
  })
}

/**
 * End the Twitch session behind a connection, so the next sign-in starts at Twitch's own form.
 * Resolves false when the viewer declines, and leaves the session as it was.
 */
const signOut = (client: Client, iframe: HTMLIFrameElement, signal: AbortSignal) => bounded(signal, 45_000, async active => {
  const settled = async (frame: Frame) => {
    while (true) {
      const state = await nextStatus(client, frame, active)
      if (state !== 'pending') return state
    }
  }
  if (!await permitted(client, active)) return false
  active.throwIfAborted()
  const frame = await attach(client, iframe)
  // FKN clears its own jar without loading Twitch. It never clears the browser's cookies,
  // so a native session can only end through Twitch's own control.
  if (client.backend === 'cloud') {
    await frame.clearCookies()
    return true
  }
  await frame.goto(desktopTwitch(twitch + '/directory'), { waitUntil: 'commit', timeout: 15_000 })
  if (await settled(frame) !== 'connected') return true
  if (!await allowed(frame, active, 'interaction', leaving)) return false
  active.throwIfAborted()
  if (!await visible(frame, logOut)) await frame.locator(menu).first().click({ reason: leaving, timeout: 2400 })
  while (!await visible(frame, logOut)) await delay(300, active)
  let state = await settled(frame)
  // Twitch reloads the page as a guest, possibly under the press itself, so only the guest page
  // confirms the result. A session that stays connected runs into the time limit.
  if (state === 'connected') {
    await frame.locator(logOut).first().click({ reason: leaving, timeout: 2400 }).catch(error => {
      if (client.isPermissionDenied(error)) throw error
    })
  }
  while (state !== 'guest') state = await settled(frame)
  return true
})

/** Tally retains a way to open Twitch pages, never a copy of Twitch's sign-in information. */
const twitchSession = (client: Client) => {
  const controller = new AbortController()
  const { signal } = controller
  return {
    signal, backend: client.backend,
    disconnect: () => controller.abort(),
    signOut: (iframe: HTMLIFrameElement) => signOut(client, iframe, signal),
    attach: async (iframe: HTMLIFrameElement, onClose?: () => void, options: { hosts?: string[], automatic?: boolean } = {}) => {
      const { hosts, automatic = false } = options
      if (!await permitted(client, signal, hosts)) {
        throw Object.assign(Error('Twitch access declined.'), { name: 'PermissionDeniedError', status: 403 })
      }
      const page = await frameTask(signal, () => attach(client, iframe, onClose, hosts))
      if (!hosts) accountFrames.set(page, { backend: client.backend, automatic })
      return page
    },
  }
}

/** A confirmed Twitch connection. Disconnect stops in-flight work and refuses further attachments. signOut ends Twitch's own session first. */
export type Session = ReturnType<typeof twitchSession>
