import type { RefObject } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { X } from 'lucide-preact'
import type { PlayerAudio } from './audio'
import type { StreamControls } from './engine'
import {
  identifyPlayback, MAGNI_URI, messages, names, report, sources,
  type Recording, type Result, type Selection,
} from './magni-client'

type Props = {
  open: boolean
  close: () => void
  trigger: RefObject<HTMLButtonElement | null>
  output: () => HTMLVideoElement | undefined
  video: HTMLVideoElement
  automatic: ReturnType<typeof useAutomaticMusic>
}

const disclosures: Record<Selection, string> = {
  shazam: 'Sends an 8-second audio fingerprint to Shazam through Magni.',
  all: 'Sends an 8-second sample to Shazam (fingerprint), Google and AudD (audio clip) through Magni.',
  google: 'Sends an 8-second audio clip to Google Sound Search through Magni.',
  audd: 'Sends an 8-second audio clip to AudD through Magni.',
}

/** Restore only a saved service on an eligible public video. Only a direct user choice can install Magni. */
export const useAutomaticMusic = (video: HTMLVideoElement, audio: PlayerAudio, stream: StreamControls, allowed: boolean,
  preference: Selection | false | undefined, save: (value: Selection | false) => void) => {
  const [service, setService] = useState<Selection>()
  const [installing, setInstalling] = useState(false)
  const [result, setResult] = useState<Result>()
  const ticket = useRef(0)
  const clear = () => {
    ticket.current++
    setResult(undefined)
  }
  useLayoutEffect(() => {
    const id = ++ticket.current
    setInstalling(false)
    setResult(undefined)
    if (!allowed || !preference) setService(undefined)
    else if (service !== preference) {
      setService(undefined)
      void import('../platform').then(async ({ default: platform }) => {
        const packages = await platform.packages()
        const list = await packages.list()
        if (id === ticket.current && list.some(item => item.uri === MAGNI_URI)) setService(preference)
      }).catch(() => {})
    }
    return () => { ticket.current++ }
  }, [allowed, preference, video])
  const change = async (next?: Selection) => {
    clear()
    if (!next) {
      setService(undefined)
      save(false)
      return
    }
    const id = ticket.current
    setInstalling(true)
    try {
      const packages = await (await import('../platform')).default.packages()
      if (id !== ticket.current) return
      const installed = await packages.install(MAGNI_URI, { noConfirm: true })
      if (id !== ticket.current) return
      if (!installed) return setResult({ status: 'cancelled' })
      setService(next)
      save(next)
    } catch {
      if (id === ticket.current) setResult({ status: 'error', reason: 'plugin' })
    } finally {
      if (id === ticket.current) setInstalling(false)
    }
  }
  useLayoutEffect(() => {
    if (!service || !allowed) return
    const controller = new AbortController()
    const report = (answer?: Result) => {
      if (controller.signal.aborted) return
      if (answer?.status === 'error' || answer?.status === 'cancelled') setService(undefined)
      setResult(answer)
    }
    const eligible = () => audio.output(video) === video && stream.broadcast?.kind !== 'break'
    void import('./automatic-music').then(({ watchMusic }) => {
      if (controller.signal.aborted) return
      watchMusic(video, service, eligible, controller.signal, report)
    }).catch(() => report({ status: 'error', reason: 'plugin' }))
    return () => controller.abort()
  }, [video, audio, stream, service, allowed])
  const song = result?.status === 'match' ? result.track.title + ' · ' + result.track.artist : undefined
  return { service, result, song, installing, clear, change: allowed ? change : undefined }
}

const SongCover = ({ song }: { song: Recording }) => {
  const [failed, setFailed] = useState<string[]>([])
  const tracks = sources(song).filter(track => track.artwork && !failed.includes(track.artwork))
  const image = (tracks.find(track => track.provider !== 'google') ?? tracks[0])?.artwork
  return image ? <img key={image} alt="" width={56} height={56} referrerPolicy="no-referrer" src={image}
    onError={() => setFailed(old => [...old, image])} /> : null
}

const linksOf = (song: Recording) => {
  const entries: { label: string, url?: string, key: string }[] = []
  const seen = new Set<string>()
  const push = (label: string, url: string | undefined, key: string) => {
    if (url) {
      if (seen.has(url)) return
      seen.add(url)
    }
    entries.push({ label, url, key })
  }
  for (const track of sources(song)) {
    push(names[track.provider], track.url, track.provider + '-main')
    if (track.appleMusic) push('Apple Music', track.appleMusic, track.provider + '-apple')
    if (track.spotify) push('Spotify', track.spotify, track.provider + '-spotify')
  }
  return entries
}

/** In-player music identification through the opt-in Magni FKN plugin (`magni@1`). */
export const IdentifyMusic = ({ open, close, trigger, output, video, automatic }: Props) => {
  const panel = useRef<HTMLDivElement>(null)
  const active = useRef<AbortController | undefined>(undefined)
  const [provider, setProvider] = useState<Selection>(automatic.service ?? 'all')
  const [phase, setPhase] = useState<'listening' | 'searching'>()
  const [manual, setResult] = useState<Result>()
  const result = automatic.result ?? manual
  const [copiedUrl, setCopiedUrl] = useState<string>()
  const [fallbackUrl, setFallbackUrl] = useState<string>()

  const stop = () => {
    active.current?.abort()
    active.current = undefined
    setPhase(undefined)
  }

  useEffect(() => {
    stop()
    setResult(undefined)
    setCopiedUrl(undefined)
    setFallbackUrl(undefined)
  }, [video])

  useEffect(() => () => stop(), [])

  useLayoutEffect(() => {
    if (!automatic.service) return
    stop()
    setProvider(automatic.service)
    setResult(undefined)
  }, [automatic.service])

  useLayoutEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      const node = event.target as Node
      if (event.type === 'focusin' && node === video.parentElement) return
      if (!panel.current?.contains(node) && !trigger.current?.contains(node)) close()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
      trigger.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    panel.current?.querySelector<HTMLElement>('select, button')?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open, video])

  if (!open) return null

  const listen = async () => {
    if (automatic.service) return
    automatic.clear()
    if (active.current) {
      stop()
      return
    }
    const target = output()
    if (!target) {
      setResult({ status: 'error', reason: 'no-audio' })
      return
    }
    if (target.paused || target.ended) {
      setResult({ status: 'error', reason: 'no-audio' })
      return
    }
    if (target.muted || target.volume === 0) {
      setResult({ status: 'error', reason: 'muted' })
      return
    }
    const controller = active.current = new AbortController()
    const onVolume = () => {
      if (output() !== target || target.muted || target.volume === 0) controller.abort()
    }
    target.addEventListener('volumechange', onVolume, { signal: controller.signal })
    setResult(undefined)
    setCopiedUrl(undefined)
    setFallbackUrl(undefined)
    setPhase('listening')
    const answer = await identifyPlayback(target, {
      provider,
      signal: controller.signal,
      onPhase: next => { if (active.current === controller) setPhase(next) },
    })
    if (active.current !== controller) return
    controller.abort()
    active.current = undefined
    setPhase(undefined)
    setResult(answer)
  }

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedUrl(url)
      setFallbackUrl(undefined)
    } catch {
      setFallbackUrl(url)
    }
  }

  const framed = window.top !== window
  const summary = result?.outcomes && result.matches
    ? report('all', result.outcomes, result.matches)
    : result?.status === 'match'
      ? { matches: result.matches ?? [{ track: result.track }], notes: [] }
      : result?.status === 'error'
        ? { matches: [], notes: [messages[result.reason]] }
        : result?.status === 'no-match'
          ? { matches: [], notes: ['No match found. Try another part of the song.'] }
          : undefined

  return <div class="music-panel" ref={panel} tabIndex={-1} role="group" aria-label="Identify music">
    <div class="music-header">
      <strong>Identify music</strong>
      <button type="button" class="music-close" aria-label="Close identify music" onClick={() => {
        close()
        trigger.current?.focus({ preventScroll: true })
      }}><X size={16} /></button>
    </div>
    <label class="music-service">Recognition service
      <select aria-label="Recognition service" value={provider} disabled={!!phase || !!automatic.service || automatic.installing}
        onChange={event => {
          automatic.clear()
          setProvider(event.currentTarget.value as Selection)
          setResult(undefined)
        }}>
        <option value="all">All services</option>
        <option value="shazam">Shazam</option>
        <option value="google">Google</option>
        <option value="audd">AudD</option>
      </select>
    </label>
    <p class="music-note" id="music-disclosure">{disclosures[provider]}</p>
    {automatic.change && <label class="music-automatic">
      <input type="checkbox" aria-describedby="music-disclosure auto-disclosure" checked={!!automatic.service || automatic.installing}
        disabled={!!phase || automatic.installing} onChange={event => {
        setResult(undefined)
        setCopiedUrl(undefined)
        setFallbackUrl(undefined)
        void automatic.change?.(event.currentTarget.checked ? provider : undefined)
      }} />
      Auto-identify songs
    </label>}
    {automatic.change && <p class="music-note" id="auto-disclosure">Auto checks locally and sends likely songs at most once every 90 seconds.</p>}
    {automatic.service && !result && <p class="music-status" role="status">Waiting for music…</p>}
    {automatic.result?.status === 'cancelled' && <p class="music-status" role="status">Automatic recognition stopped.</p>}
    {!automatic.service && <button type="button" disabled={automatic.installing} class={phase ? 'music-action' : 'music-action primary'} onClick={() => void listen()}>
      {phase ? 'Cancel' : result && result.status !== 'cancelled' ? 'Listen again' : 'Listen'}
    </button>}
    {phase && <p class="music-status" role="status" aria-live="polite">
      {phase === 'listening' ? 'Listening…' : 'Searching…'}
    </p>}
    {summary && <div class="music-results" aria-live="polite">
      {summary.matches.map((song, index) => {
        const meta = [song.track.album, song.track.year].filter(Boolean).join(' · ')
        const links = linksOf(song)
        return <section key={song.track.title + '/' + song.track.artist + '/' + index} class="music-match">
          <div class="music-record">
            <SongCover song={song} />
            <div>
              <strong>{song.track.title}</strong>
              <span class="music-artist">{song.track.artist}</span>
              {meta && <small class="music-meta">{meta}</small>}
            </div>
          </div>
          <div class="music-links">
            {links.map(entry => !entry.url ? <span key={entry.key}>{entry.label}</span>
              : !framed ? <a key={entry.key} href={entry.url} target="_blank" rel="noopener noreferrer">{entry.label}</a>
                : fallbackUrl === entry.url
                  ? <input key={entry.key} readOnly value={entry.url} aria-label={entry.label + ' link'}
                    onFocus={event => event.currentTarget.select()} />
                  : <button key={entry.key} type="button" onClick={() => void copyLink(entry.url!)}>
                    {copiedUrl === entry.url ? 'Link copied' : 'Copy ' + entry.label + ' link'}
                  </button>)}
          </div>
        </section>
      })}
      {summary.notes.map(note => <p key={note} class="music-status" role="status">{note}</p>)}
    </div>}
  </div>
}
