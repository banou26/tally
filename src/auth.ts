import type { Frame } from '@fkn/lib'
import type platform from './platform'

type Client = typeof platform

const twitch = 'https://www.twitch.tv'
const login = twitch + '/login'
const domains = ['www.twitch.tv']
const signedOut = '[data-a-target="login-button"], [data-a-target="signup-button"], [data-a-target="passport-login-button"]'
const avatar = '[data-a-target="user-menu-toggle"] img'

/** Only explicit viewer actions may show FKN's extension setup. Dismissing it leaves playback alone. */
export const nativeClient = async (prompt: boolean, signal: AbortSignal) => {
  const client = (await import('./platform')).default
  signal.throwIfAborted()
  if (client.isExtensionExposed()) return client
  if (!prompt) {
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
    return !signal.aborted && client.isExtensionExposed() ? client : undefined
  }
  try {
    await client.waitForExtensionExposure()
    return client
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

/** Wait without leaving timers behind when a viewer navigates, cancels or disconnects. */
export const delay = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted()
  const stop = () => {
    clearTimeout(timer)
    reject(signal.reason)
  }
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', stop)
    resolve()
  }, ms)
  signal.addEventListener('abort', stop, { once: true })
})

// Twitch sign-in and account requests must stay on the same attached browser session.
const attach = (client: Client, iframe: HTMLIFrameElement, onClose?: () => void) =>
  client.attachFrame({ iframe, cookies: 'native', domains, onClose })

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
export const connect = async (client: Client, iframe: HTMLIFrameElement, signal: AbortSignal, reconnect = false) => {
  const closed = new AbortController()
  const active = AbortSignal.any([signal, closed.signal, AbortSignal.timeout(reconnect ? 18_000 : 600_000)])
  return frameTask(active, async () => {
    const frame = await attach(client, iframe, () => closed.abort())
    active.throwIfAborted()
    await frame.goto(reconnect ? twitch + '/directory' : login, { waitUntil: 'commit', timeout: 15_000 })
    while (true) {
      await delay(600, active)
      try {
        const state = await accountStatus(frame)
        active.throwIfAborted()
        if (state === 'connected') return twitchSession(client)
        if (reconnect && state === 'guest') return
      } catch (error) {
        active.throwIfAborted()
        if (client.isPermissionDenied(error) || client.isLocatorInvalid(error) || client.isLocatorUnsupported(error)) throw error
        // Twitch may replace the login document between the two checks.
      }
    }
  })
}

/** Tally retains a way to open Twitch pages, never a copy of Twitch's sign-in information. */
const twitchSession = (client: Client) => {
  const controller = new AbortController()
  const { signal } = controller
  return {
    signal,
    disconnect: () => controller.abort(),
    attach: async (iframe: HTMLIFrameElement, onClose?: () => void) => {
      signal.throwIfAborted()
      const frame = await attach(client, iframe, onClose)
      signal.throwIfAborted()
      return frame
    },
  }
}

/** A confirmed Twitch connection. Disconnect stops in-flight work and refuses further attachments. */
export type Session = ReturnType<typeof twitchSession>
