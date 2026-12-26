import type { UrlHandlerResult } from '@fkn/lib/extension'
import { DEFAULT_PARTY_PATH } from '@banou/watch-together/invite'
import { ChevronDown, ChevronRight, ExternalLink, Link2 } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { publicQuery } from './catalog'
import { OptionSwitch } from './feed-settings'
import { atLanding, clipPath, dropsPath, dropsRoute, rememberLanding, route, site, twitchHosts, watchPath, type Target } from './routes'

const website = () => import.meta.env.MODE !== 'package' && window === window.top && location.origin === site
const selection = { hosts: twitchHosts }
type Client = typeof import('@fkn/lib/extension')
const enabled = (result: UrlHandlerResult, host: string) =>
  result.hosts.some(row => row.host === host && row.state === 'enabled' && row.destination === site)

// Replacing an origin removes the distinction between clips.twitch.tv/Slug
// and twitch.tv/slug. Only ask for the public IDs when both paths are possible.
const identify = async (channel: string, slug: string, signal: AbortSignal) => {
  const result = await publicQuery<{ user?: { login: string } | null, clip?: { slug: string } | null }>(
    'query TallyLink($login: String!, $slug: ID!) { user(login: $login) { login } clip(slug: $slug) { slug } }',
    { login: channel, slug }, signal)
  if (result.clip?.slug === slug && result.user === null) return 'clip'
  if (result.user?.login === channel && result.clip === null) return 'channel'
}

let original: Client | undefined
let choices: Target[] = []
const prepare = async (url: URL, signal: AbortSignal) => {
  const client = await import('@fkn/lib/extension')
  if (signal.aborted || !client.canRegisterUrlHandler()) return
  const result = await client.getUrlHandlers(selection)
  if (signal.aborted || result.status !== 'ok' || !twitchHosts.some(host => enabled(result, host))) return
  let target = watchPath(url)
  const clip = enabled(result, 'clips.twitch.tv') && clipPath(url.pathname)
  if (clip && target?.kind === 'live') {
    const kind = await identify(target.id, clip.id, AbortSignal.any([signal, AbortSignal.timeout(1500)])).catch(() => undefined)
    if (signal.aborted) return
    if (kind === 'clip') target = clip
    if (!kind) {
      choices = [target, clip]
      target = undefined
    }
  } else if (clip && !target) target = clip
  if (url.href !== location.href) return
  original = client
  const drops = dropsPath(url)
  if (drops && twitchHosts.some(host => host !== 'clips.twitch.tv' && enabled(result, host))) {
    return rememberLanding(dropsRoute(drops))
  }
  rememberLanding(target ? route(target) : choices.length ? '#/choose-twitch' : '#/unavailable')
}

/** Resolve an incoming website path before normalizing it. Only the root and dedicated invite path own their fragments. */
export const openWebsiteEntry = () => {
  if (!website() || location.pathname === '/' || location.pathname === DEFAULT_PARTY_PATH ||
    document.documentElement.dataset.fknExtension !== 'true') return
  // An unresponsive extension must not strand a normal channel visit on an empty page.
  const deadline = AbortSignal.timeout(2200)
  return Promise.race([prepare(new URL(location.href), deadline), new Promise<void>(done => {
    deadline.addEventListener('abort', () => done(), { once: true })
  })])
}

/** If a short name could be a channel or a clip, ask locally without opening either player. */
export const WebsiteChoices = ({ choose }: { choose: (hash: string) => void }) => choices.length && atLanding() ? <>
  <h1>Open Twitch link</h1>
  {choices.map(target => <button type="button" key={target.kind} onClick={() => {
    const hash = route(target)
    rememberLanding(hash)
    choose(hash)
  }}>{target.kind === 'live' ? 'Channel' : 'Clip'} · {target.id}</button>)}
</> : <h1>Link unavailable</h1>

/** The extension owns the original tab and address. Never construct a return URL. */
export const OriginalLink = () => {
  const [message, setMessage] = useState('')
  if (!original || !atLanding()) return null
  return <>
    <button type="button" class="original-link" onClick={async event => {
      if (!event.isTrusted || !original?.canRegisterUrlHandler()) return
      const answer = await original.openOriginalUrlOnce().catch(() => undefined)
      if (answer?.status !== 'opening') setMessage(answer?.status === 'no-original'
        ? 'No original link for this tab.' : 'Couldn’t open Twitch. Try again.')
    }}><ExternalLink size={16} />Open original once</button>
    {message && <p role="status">{message}</p>}
  </>
}

/** Link choices belong to the browser extension and never enter Tally preferences or cloud sync. */
export const TwitchLinks = () => {
  const [client, setClient] = useState<Client>()
  const [result, setResult] = useState<UrlHandlerResult>()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string[]>([])
  const [message, setMessage] = useState('')
  const revision = useRef(0)
  const refresh = async (api: Client) => {
    const version = ++revision.current
    const next = api.canRegisterUrlHandler() ? await api.getUrlHandlers(selection).catch(() => undefined)
      : { status: 'unsupported' as const, hosts: [] }
    if (version === revision.current) setResult(next ?? { status: 'unavailable', hosts: [] })
  }
  useEffect(() => {
    if (!website()) return
    let disposed = false
    let off: (() => void) | undefined
    void import('@fkn/lib/extension').then(api => {
      if (disposed) return
      setClient(api)
      const update = () => { void refresh(api) }
      if (api.canRegisterUrlHandler()) off = api.onUrlHandlersChange(update)
      update()
    }).catch(() => { if (!disposed) setResult({ status: 'unsupported', hosts: [] }) })
    return () => { disposed = true; off?.(); revision.current++ }
  }, [])
  if (!website()) return null
  // One request covers every website it names, and the extension lets the viewer choose among them.
  const change = async (hosts: string[], active: boolean) => {
    if (!client || busy.length || !client.canRegisterUrlHandler()) return
    setBusy(hosts)
    setMessage('')
    try {
      const reply = await (active ? client.unregisterUrlHandler({ hosts }) :
        client.registerUrlHandler({ hosts, destination: site, reason: 'Open Twitch links in Tally' }))
      if (reply.status === 'unsupported') return setResult(reply)
      if (reply.status === 'denied') setMessage('Not approved.')
      else if (reply.status === 'unverified') setMessage('FKN couldn’t verify Tally.')
      else if (['unavailable', 'invalid', 'gesture-required'].includes(reply.status)) setMessage('Couldn’t update Twitch links. Try again.')
      await refresh(client)
    } catch {
      setMessage('Couldn’t update Twitch links. Try again.')
    } finally { setBusy([]) }
  }
  const ready = result?.status === 'ok'
  const retry = !!client && !!result && !ready && result.status !== 'unsupported'
  const count = ready && result ? twitchHosts.filter(host => enabled(result, host)).length : 0
  const usable = twitchHosts.filter(host => result?.hosts.some(row => row.host === host && row.state !== 'unavailable'))
  const missing = usable.filter(host => !result || !enabled(result, host))
  const label = !result ? 'Checking…' : ready ? count ? count + ' enabled in this browser' : 'Off in this browser'
    : retry ? 'Unavailable · Retry' : 'Requires a compatible FKN extension'
  return <>
    <button type="button" class="sheet-link" aria-label={retry ? 'Retry Twitch links' : 'Twitch links'}
      disabled={!ready && !retry} aria-expanded={ready ? open : undefined}
      onClick={() => retry ? void refresh(client) : setOpen(!open)}>
      <Link2 size={17} /><span>Twitch links<small>{label}</small></span>
      {ready && (open ? <ChevronDown size={16} /> : <ChevronRight size={16} />)}
    </button>
    {open && ready && result && <div role="group" aria-label="Open websites in Tally">
      <OptionSwitch label="All Twitch links" description={busy.length > 1 ? 'Waiting for FKN…' : 'One question for all websites below'}
        checked={!!usable.length && !missing.length} disabled={!!busy.length || !usable.length}
        toggle={event => { if (event.isTrusted) void change(missing.length ? missing : usable, !missing.length) }} />
      {twitchHosts.map(host => {
        const row = result.hosts.find(item => item.host === host)
        const active = enabled(result, host)
        const unavailable = !row || row.state === 'unavailable'
        return <OptionSwitch key={host} label={host} checked={active} disabled={!!busy.length || unavailable}
          description={busy.includes(host) ? 'Waiting for FKN…' : unavailable ? 'Unavailable' :
            host === 'twitch.tv' ? 'Forwarded links also need www.twitch.tv' : undefined}
          toggle={event => { if (event.isTrusted) void change([host], active) }} />
      })}
      {message && <p role="status">{message}</p>}
      <OriginalLink />
    </div>}
  </>
}
