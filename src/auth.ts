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

/** Only explicit viewer actions may show FKN's extension setup. Dismissing it leaves playback alone. */
export const accountClient = async (restore: Backend | undefined, signal: AbortSignal): Promise<Client | undefined> => {
  const client = (await import('./platform')).default
  signal.throwIfAborted()
  // Restoring must never silently switch Twitch accounts when extension availability changes.
  if (restore === 'cloud') return client.cloudLogin ? { ...client, backend: 'cloud' } : undefined
  if (client.isExtensionExposed()) return { ...client, backend: 'native' }
  if (restore || client.cloudLogin) {
    // FKN's normal exposure wait offers installation on timeout. A tab restore must stay silent.
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        client.extensionEvents.removeEventListener('statuschange', changed)
        resolve()
      }
      const changed = () => { if (client.isExtensionExposed()) done() }
      const timer = setTimeout(done, 2000)
      client.extensionEvents.addEventListener('statuschange', changed)
      signal.addEventListener('abort', done, { once: true })
    })
    signal.throwIfAborted()
    if (client.isExtensionExposed()) return { ...client, backend: 'native' }
    return restore ? undefined : { ...client, backend: 'cloud' }
  }
  try {
    await client.waitForExtensionExposure()
    return { ...client, backend: 'native' }
  } catch {
    return
  }
}

const visible = async (frame: Frame, selector: string) => {
  const match = frame.locator(selector)
  return await match.count({ timeout: 1000 }) > 0 && match.first().isVisible({ timeout: 1000 })
}

/** The menu exists for guests too. Only Twitch's signed-in avatar can confirm an account. */
export const accountStatus = async (frame: Frame) => {
  if (await visible(frame, signedOut)) return 'guest'
  if (!await visible(frame, avatar)) return 'pending'
  try {
    const url = URL.parse(await frame.currentUrl())
    return url?.origin === twitch && !/^\/(login|signup)(\/|$)/.test(url.pathname) ? 'connected' : 'pending'
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'ExtensionOperationUnsupportedError'
      || !('operation' in error) || error.operation !== 'currentUrl') throw error
    // Through extension 0.1.64, url() identifies the requested host only. FKN scopes the live
    // locators to that host. Twitch's navigation distinguishes the main app from its login page.
    return URL.parse(frame.url())?.origin === twitch && await visible(frame, 'nav a[href="/directory"]')
      ? 'connected' : 'pending'
  }
}

/** One read after a short wait. Twitch may replace the document between the two checks, which reads as pending. */
const nextStatus = async (client: Client, frame: Frame, active: AbortSignal) => {
  await delay(600, active)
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

// Twitch sign-in and account requests must stay on the same attached browser session.
const attach = (client: Client, iframe: HTMLIFrameElement, onClose?: () => void, area: 'viewer' | 'clips' = 'viewer') => {
  const options = { iframe, domains: [area === 'clips' ? 'dashboard.twitch.tv' : 'www.twitch.tv'], onClose }
  return client.backend === 'cloud'
    ? client.cloudLogin!({ ...options, cookies: 'persistent' })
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

/** Authenticate through Twitch's own page. A reconnect only checks the existing session and never asks for sign-in. */
export const connect = async (client: Client, iframe: HTMLIFrameElement, signal: AbortSignal, reconnect = false, signup = false) => {
  const closed = new AbortController()
  const active = AbortSignal.any([signal, closed.signal, AbortSignal.timeout(reconnect ? 18_000 : 600_000)])
  return frameTask(active, async () => {
    const frame = await attach(client, iframe, () => closed.abort())
    active.throwIfAborted()
    await frame.goto(reconnect ? desktopTwitch(twitch + '/directory') : signup ? twitch + '/signup' : login, { waitUntil: 'commit', timeout: 15_000 })
    while (true) {
      const state = await nextStatus(client, frame, active)
      if (state === 'connected') return twitchSession(client)
      if (reconnect && state === 'guest') return
    }
  })
}

/**
 * End the Twitch session behind a connection, so the next sign-in starts at Twitch's own form.
 * Resolves false when the viewer declines, and leaves the session as it was.
 */
const signOut = (client: Client, iframe: HTMLIFrameElement, signal: AbortSignal) => {
  // The viewer may take any time to answer FKN's permission card. Only the page work is bounded.
  const bounded = <T>(run: (active: AbortSignal) => Promise<T>) => {
    const active = AbortSignal.any([signal, AbortSignal.timeout(25_000)])
    return frameTask(active, () => run(active))
  }
  const settled = async (frame: Frame, active: AbortSignal) => {
    while (true) {
      const state = await nextStatus(client, frame, active)
      if (state !== 'pending') return state
    }
  }
  return frameTask(signal, async () => {
    const frame = await bounded(() => attach(client, iframe))
    // FKN clears its own jar without loading Twitch. It never clears the browser's cookies,
    // so the extension's session can only end through Twitch's own control.
    if (client.backend === 'cloud') {
      await frame.clearCookies()
      return true
    }
    const signedIn = await bounded(async active => {
      await frame.goto(desktopTwitch(twitch + '/directory'), { waitUntil: 'commit', timeout: 15_000 })
      return await settled(frame, active) === 'connected'
    })
    if (!signedIn) return true
    const [grant] = await frame.requestPermissions([{ category: 'interaction', reason: leaving }])
    signal.throwIfAborted()
    if (!grant?.allow) return false
    return bounded(async active => {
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
    /** Whether leaving ends the Twitch session (Log Out) or only this connection (Disconnect). */
    logsOut: client.backend === 'cloud' || client.twitchLogOut,
    disconnect: () => controller.abort(),
    signOut: (iframe: HTMLIFrameElement) => signOut(client, iframe, signal),
    attach: async (iframe: HTMLIFrameElement, onClose?: () => void, area?: 'viewer' | 'clips') => {
      signal.throwIfAborted()
      const frame = await attach(client, iframe, onClose, area)
      signal.throwIfAborted()
      return frame
    },
  }
}

/** A confirmed Twitch connection. Disconnect stops in-flight work and refuses further attachments. signOut ends Twitch's own session first. */
export type Session = ReturnType<typeof twitchSession>
