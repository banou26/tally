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
  if (restore === 'cloud') return { ...client, backend: 'cloud' }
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
  if (nativeFrames(client)) return { ...client, backend: 'native' }
  return restore ? undefined : { ...client, backend: 'cloud' }
}

const visible = async (frame: Frame, selector: string) => {
  const match = frame.locator(selector)
  return await match.count({ timeout: 1000 }) > 0 && match.first().isVisible({ timeout: 1000 })
}

/** Extensions before 0.1.65 identify the missing operation separately from denied or failed reads. */
export const lacksCurrentUrl = (error: unknown) => error instanceof Error &&
  error.name === 'ExtensionOperationUnsupportedError' && 'operation' in error && error.operation === 'currentUrl'

/** The menu exists for guests too. Only Twitch's signed-in avatar can confirm an account. */
export const accountStatus = async (frame: Frame) => {
  if (await visible(frame, signedOut)) return 'guest'
  if (!await visible(frame, avatar)) return 'pending'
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

const viewer = ['www.twitch.tv']

/** FKN Desktop opens a site signed out until the viewer says yes to that exact host. */
export const asksForHosts = (client: Client) => client.backend === 'native' && client.requiresNetworkForFrameSignIn()

/** Whether the viewer lets Tally open these hosts as them. After a no, Twitch would look like a guest's. The answer may take any time. */
export const permitted = async (client: Client, hosts = viewer) => {
  if (!asksForHosts(client)) return true
  const [grant] = await client.askPermissions([{ category: 'network', hosts }])
  return !!grant?.allow
}

/** Twitch sign-in and account requests must stay on the same attached browser session. */
export const attach = (client: Client, iframe: HTMLIFrameElement, onClose?: () => void, hosts = viewer) => {
  const options = { iframe, domains: hosts, onClose }
  return client.backend === 'cloud'
    ? client.cloudLogin({ ...options, cookies: 'persistent' })
    : client.attachFrame({ ...options, cookies: 'native' })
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

/** The viewer may take any time to answer FKN's questions. Only the work between them is bounded. */
export const bounded = <T>(signal: AbortSignal, ms: number, run: (active: AbortSignal) => Promise<T>) => {
  const active = AbortSignal.any([signal, AbortSignal.timeout(ms)])
  return frameTask(active, () => run(active))
}

/** Authenticate through Twitch's own page. A reconnect only checks the existing session and never asks for sign-in. */
export const connect = async (client: Client, iframe: HTMLIFrameElement, signal: AbortSignal, reconnect = false, signup = false) => {
  const closed = new AbortController()
  const active = AbortSignal.any([signal, closed.signal, AbortSignal.timeout(reconnect ? 18_000 : 600_000)])
  return frameTask(active, async () => {
    const frame = await attach(client, iframe, () => closed.abort())
    active.throwIfAborted()
    const destination = reconnect ? desktopTwitch(twitch + '/directory') : signup ? twitch + '/signup' : login
    // The extension copies children of a named host, never its parent. A first-party
    // sign-in can belong to twitch.tv even though the directory is on www.twitch.tv.
    await frame.goto(destination, {
      waitUntil: 'commit', timeout: 15_000,
      ...(client.backend === 'native' && { domains: ['twitch.tv'] }),
    })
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
const signOut = (client: Client, iframe: HTMLIFrameElement, signal: AbortSignal) => {
  const settled = async (frame: Frame, active: AbortSignal) => {
    while (true) {
      const state = await nextStatus(client, frame, active)
      if (state !== 'pending') return state
    }
  }
  return frameTask(signal, async () => {
    if (!await permitted(client)) throw Error('Twitch access declined.')
    const frame = await bounded(signal, 25_000, () => attach(client, iframe))
    // FKN clears its own jar without loading Twitch. It never clears the browser's cookies,
    // so the extension's session can only end through Twitch's own control.
    if (client.backend === 'cloud') {
      await frame.clearCookies()
      return true
    }
    const signedIn = await bounded(signal, 25_000, async active => {
      await frame.goto(desktopTwitch(twitch + '/directory'), { waitUntil: 'commit', timeout: 15_000 })
      return await settled(frame, active) === 'connected'
    })
    if (!signedIn) return true
    const [grant] = await frame.requestPermissions([{ category: 'interaction', reason: leaving }])
    signal.throwIfAborted()
    if (!grant?.allow) return false
    return bounded(signal, 25_000, async active => {
      if (!await visible(frame, logOut)) await frame.locator(menu).first().click({ reason: leaving, timeout: 2400 })
      while (!await visible(frame, logOut)) await delay(300, active)
      let state = await settled(frame, active)
      // Twitch reloads the page as a guest, possibly under the press itself, so only the guest page
      // confirms the result. A session that stays connected runs into the time limit.
      if (state === 'connected') {
        await frame.locator(logOut).first().click({ reason: leaving, timeout: 2400 }).catch(error => {
          if (client.isPermissionDenied(error)) throw error
        })
      }
      while (state !== 'guest') state = await settled(frame, active)
      return true
    })
  })
}

/** Tally retains a way to open Twitch pages, never a copy of Twitch's sign-in information. */
const twitchSession = (client: Client) => {
  const controller = new AbortController()
  const { signal } = controller
  return {
    signal, backend: client.backend,
    disconnect: () => controller.abort(),
    signOut: (iframe: HTMLIFrameElement) => signOut(client, iframe, signal),
    attach: async (iframe: HTMLIFrameElement, onClose?: () => void, hosts?: string[]) => {
      signal.throwIfAborted()
      if (!await permitted(client, hosts)) {
        throw Object.assign(Error('Twitch access declined.'), { name: 'PermissionDeniedError', status: 403 })
      }
      signal.throwIfAborted()
      const frame = await attach(client, iframe, onClose, hosts)
      signal.throwIfAborted()
      return frame
    },
  }
}

/** A confirmed Twitch connection. Disconnect stops in-flight work and refuses further attachments. signOut ends Twitch's own session first. */
export type Session = ReturnType<typeof twitchSession>
