import type { ExtensionAboutPanel } from './about'
import { accountClient, ask, asksForHosts, attach, bounded, isDesktop, permitted, type Session } from './auth'
import { desktopTwitch, targetOf } from './routes'

type IsolateArgs = { login: string, extId: string, name: string }

// Runs serialized inside the attached Twitch /about document without closures.
const isolateExtensionPanel = async ({ login, extId, name }: IsolateArgs): Promise<'ready' | 'missing'> => {
  if (location.origin !== 'https://www.twitch.tv' || location.pathname.toLowerCase() !== '/' + login + '/about') return 'missing'
  const lowerName = name.toLowerCase()
  for (let attempt = 0; attempt < 40; attempt++) {
    for (const video of document.querySelectorAll('video')) {
      video.muted = true
      video.pause()
    }
    const candidates = Array.from(document.querySelectorAll<HTMLElement>('.extension-panel'))
    const match = candidates.find(el => {
      const hasExtLink = !!el.querySelector('a[href*="/ext/' + extId + '"]')
      const textMatch = lowerName.length > 0 && (el.textContent ?? '').toLowerCase().includes(lowerName)
      const hasFrame = !!el.querySelector('iframe[src*="supervisor.ext-twitch.tv"], iframe')
      return hasFrame && (hasExtLink || textMatch)
    })
    const frame = match?.querySelector<HTMLIFrameElement>('iframe[src*="supervisor.ext-twitch.tv"], iframe')
    if (match && frame) {
      let style = document.getElementById('tally-ext-isolate')
      if (!style) {
        style = document.createElement('style')
        style.id = 'tally-ext-isolate'
        document.head.append(style)
      }
      document.querySelectorAll('[data-tally-ext-target]').forEach(node => node.removeAttribute('data-tally-ext-target'))
      frame.setAttribute('data-tally-ext-target', '1')
      style.textContent = `
        html, body { margin: 0 !important; padding: 0 !important; overflow: hidden !important; background: transparent !important; }
        body * { visibility: hidden !important; }
        iframe[data-tally-ext-target="1"] {
          visibility: visible !important;
          position: fixed !important;
          inset: 0 !important;
          width: 100vw !important;
          height: 100vh !important;
          border: 0 !important;
          margin: 0 !important;
          padding: 0 !important;
          z-index: 2147483647 !important;
          background: transparent !important;
        }
      `
      return 'ready'
    }
    await new Promise(resolve => setTimeout(resolve, 400))
  }
  return 'missing'
}

/**
 * Load one Twitch Extension panel through Twitch's own /about page inside an attached FKN frame.
 * Extension supervisor iframes enforce frame-ancestors *.twitch.tv and reject direct embeds.
 */
export const openExtensionPanel = async ({
  session, login, panel, iframe, signal, onReady, onClose,
}: {
  session?: Session
  login: string
  panel: ExtensionAboutPanel
  iframe: HTMLIFrameElement
  signal: AbortSignal
  onReady: () => void
  onClose: () => void
}): Promise<'open' | 'denied' | 'unavailable'> => {
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') return 'unavailable'
  const closed = new AbortController()
  return bounded(AbortSignal.any([signal, closed.signal, ...(session ? [session.signal] : [])]), 45_000, async active => {
    const close = () => {
      closed.abort()
      onClose()
    }
    const client = await accountClient(session?.backend, active)
    if (!client) throw Error('Extension unavailable.')
    const desktop = isDesktop(client)
    const guestExtension = !session && asksForHosts(client) && !desktop
    // The widget's own pages also allow only Twitch around them. FKN's extension lifts that for the hosts
    // of a navigation, FKN Desktop for those of the attachment, after a yes for each.
    const widget = ['supervisor.ext-twitch.tv', panel.extId + '.ext-twitch.tv']
    const hosts = desktop ? ['www.twitch.tv', ...widget] : guestExtension ? [] : ['www.twitch.tv']
    const reason = 'Display the ' + panel.name.slice(0, 60) + ' Twitch extension widget'
    if (!guestExtension && !await permitted(client, active, hosts, reason)) return 'denied'
    active.throwIfAborted()
    const frame = await attach(client, iframe, close, hosts, !session)
    // Tally's code only runs in Twitch's own page. In FKN Desktop the frame would ask for every host of the attachment;
    // for a guest on extension 0.1.82+, the blank attach names no domains so @fkn/lib does not ask for Twitch sign-in.
    const code = { category: 'evaluation' as const, reason }
    const [permission] = await ask(desktop || guestExtension
      ? client.askPermissions([{ ...code, hosts: ['www.twitch.tv'] }])
      : frame.requestPermissions([code]), active)
    active.throwIfAborted()
    if (!permission?.allow) return 'denied'
    await frame.goto(desktopTwitch('https://www.twitch.tv/' + login + '/about'), {
      waitUntil: 'commit', timeout: 25_000, domains: widget,
    })
    active.throwIfAborted()
    if (await frame.evaluate(isolateExtensionPanel, { login, extId: panel.extId, name: panel.name }) !== 'ready') return 'unavailable'
    onReady()
    return 'open'
  })
}
