import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Clapperboard, Download, X } from 'lucide-preact'
import type { Session } from './auth'
import { downloadClip, managedClips, type ClipTab, type ManagedClip } from './creator'
import { route } from './routes'
import './creator-clips.css'

type Props = { restoring: boolean, session?: Session, tab: ClipTab, signIn: { disabled: boolean, onClick: () => void } }
type Request = {
  clip: ManagedClip
  formats?: string[]
  choose?: (format: string) => void
  error?: string
}

const declined = (error: unknown) => error instanceof Error && error.name === 'PermissionDeniedError'
const refusal = 'Twitch access declined.'

const LoadingClips = () => <ul class="clip-rows" role="status" aria-label="Loading clips">
  {[0, 1, 2, 3].map(n => <li key={n} aria-hidden="true">
    <div class="clip-label"><div class="shimmer loading-cover" /><div class="loading-lines">
      <span class="shimmer" /><span class="shimmer" />
    </div></div>
    <div class="clip-control shimmer" />
  </li>)}
</ul>

const ClipList = ({ session, tab }: Required<Pick<Props, 'session' | 'tab'>>) => {
  const [items, setItems] = useState<ManagedClip[] | string>()
  const [attempt, setAttempt] = useState(0)
  const [request, setRequest] = useState<Request>()
  const pending = useRef<AbortController | undefined>(undefined)
  const opener = useRef<HTMLButtonElement | null>(null)
  const close = () => {
    pending.current?.abort()
    pending.current = undefined
    setRequest(undefined)
    opener.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setItems(undefined)
    void managedClips(session, tab, signal).then(next => {
      if (!signal.aborted && !session.signal.aborted) setItems(next)
    }).catch(error => {
      if (!signal.aborted && !session.signal.aborted) setItems(declined(error) ? refusal : 'Couldn’t load clips.')
    })
    return () => {
      controller.abort()
      pending.current?.abort()
    }
  }, [tab, session, attempt])

  const open = (clip: ManagedClip, button: HTMLButtonElement) => {
    if (pending.current) return close()
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    opener.current = button
    setRequest({ clip })
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); close() }
    }, { signal })
    void downloadClip(session, tab, clip, signal, formats => {
      const { promise, resolve } = Promise.withResolvers<string>()
      setRequest({ clip, formats, choose: label => {
        setRequest({ clip })
        resolve(label)
      } })
      return promise
    }).then(() => {
      if (!signal.aborted) close()
    }).catch(error => {
      if (signal.aborted || session.signal.aborted) return
      controller.abort()
      pending.current = undefined
      const errorText = declined(error) ? refusal : 'Download unavailable.'
      if (declined(error)) setItems(refusal)
      setRequest({ clip, error: errorText })
    })
  }

  if (!items) return <LoadingClips />
  if (typeof items === 'string') return <div class="no-results">
    <span role="status">{items}</span><button type="button" onClick={() => { close(); setAttempt(n => n + 1) }}>Retry</button>
  </div>
  if (!items.length) return <p class="no-results" role="status">No clips.</p>
  return <ul class="clip-rows">{items.map(clip => {
    const active = request?.clip === clip ? request : undefined
    return <li key={clip.id}>
      <a class="clip-label" href={route({ kind: 'clip', id: clip.id })} aria-label={clip.title}>
        <div class="preview"><Clapperboard size={25} aria-hidden="true" />
          {clip.thumbnail && <img alt="" referrerPolicy="no-referrer" loading="lazy" src={clip.thumbnail}
            onError={e => { e.currentTarget.hidden = true }} />}
        </div>
        <div><strong title={clip.title}>{clip.title}</strong>{clip.channel && <span data-channel={clip.channel.toLowerCase()}>{clip.channel}</span>}</div>
      </a>
      <button type="button" class="clip-options" aria-label={active && !active.error ? 'Cancel download' : 'Download options for ' + clip.title}
        aria-expanded={!!active && !active.error} title={active && !active.error ? 'Cancel' : 'Download options'}
        disabled={!!pending.current && !active} onClick={event => open(clip, event.currentTarget)}>
        {active && !active.error ? <X size={18} /> : <Download size={18} />}
        <span>{active && !active.error ? 'Cancel' : 'Download'}</span>
      </button>
      {active && <div class="clip-formats" role="group" aria-label={'Formats for ' + clip.title}>
        {active.error ? <span role="status">{active.error}</span> : active.formats ?
          active.formats.map(label => <button key={label} type="button" class="primary" onClick={() => active.choose?.(label)}>
            <Download size={16} />{label}
          </button>) : <span role="status" aria-label="Checking download options" class="shimmer" />}
      </div>}
    </li>
  })}</ul>
}

/** Opt-in, session-only creator lists. Public channels and regular clip playback stay independent. */
export const CreatorClips = ({ tab, session, signIn, restoring }: Props) => <main class="directory creator-clips">
  <h1>Clips</h1>
  {session || restoring ? <>
    <nav class="directory-tabs" aria-label="Clip lists">
      <a href="#/clips/created" aria-current={tab === 'created' ? 'page' : undefined}>Clips I’ve Created</a>
      <a href="#/clips/channel" aria-current={tab === 'channel' ? 'page' : undefined}>Clips of My Channel</a>
    </nav>
    {session ? <ClipList session={session} tab={tab} /> : <LoadingClips />}
  </> : <button type="button" class="primary" {...signIn}>Sign in to see your clips</button>}
</main>
