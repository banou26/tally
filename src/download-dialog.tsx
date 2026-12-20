import { Download, X } from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { liveStreamArchiveSeed } from './catalog'
import { publicRecordingsPage } from './library'
import { extractHostsFromUrls, probeArchiveByStream, type CdnArchive } from './player/cdn-archive'
import {
  downloadClipFile, downloadExtension, downloadVodRange, formatBytes, formatTimestamp, loadCdnDownloadOptions,
  loadDownloadOptions, parseTimestamp, safeFilename, selectSegments,
  type DownloadOptions, type DownloadProgress, type MediaPlaylist, type WritableSink,
} from './player/download'
import type { Target } from './routes'
import './download-dialog.css'

type SavePickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string
    types?: { description: string, accept: Record<string, string[]> }[]
  }) => Promise<{ createWritable: () => Promise<WritableSink> }>
}

const triggerBlobSave = (blob: Blob, filename: string) => {
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(href), 30_000)
}

const loadFetch = async () => (await import('./platform')).default.fetch

/** Download VODs, highlights, clips, resolved CDN archives, or a live channel's latest recording. */
export const DownloadDialog = ({ target, archive, title, currentTime, close }: {
  target: Target
  archive?: CdnArchive
  title?: string
  currentTime?: () => number
  close: () => void
}) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const activeRun = useRef<AbortController | undefined>(undefined)
  const [resolved, setResolved] = useState<{ target: Exclude<Target, { kind: 'live' }>, title: string }>()
  const [options, setOptions] = useState<DownloadOptions>()
  const [playlist, setPlaylist] = useState<MediaPlaylist>()
  const [qualityIndex, setQualityIndex] = useState(0)
  const [startText, setStartText] = useState('00:00:00')
  const [endText, setEndText] = useState('00:00:00')
  const [phase, setPhase] = useState<'loading' | 'ready' | 'switching' | 'downloading' | 'done' | 'error'>('loading')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<DownloadProgress>()
  const [savedLabel, setSavedLabel] = useState('')
  const endRef = useRef(close)
  endRef.current = close

  useLayoutEffect(() => {
    const panel = dialog.current!
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const root = document.querySelectorAll<HTMLElement>('#app > .topbar, #app > .layout')
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        activeRun.current?.abort()
        endRef.current()
      }
    }
    panel.show()
    sheet.current?.focus({ preventScroll: true })
    root.forEach(node => { node.inert = true })
    document.addEventListener('keydown', onKey)
    return () => {
      activeRun.current?.abort()
      document.removeEventListener('keydown', onKey)
      root.forEach(node => { node.inert = false })
      panel.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setPhase('loading')
    setError('')
    setOptions(undefined)
    setPlaylist(undefined)
    setResolved(undefined)
    setQualityIndex(0)
    const run = async () => {
      const send = await loadFetch()
      if (archive) {
        const chosenTarget: Exclude<Target, { kind: 'live' }> = target.kind === 'live'
          ? { kind: 'video', id: 'archive', seconds: 0 }
          : target
        const loaded = await loadCdnDownloadOptions(archive, send, signal, chosenTarget.id)
        if (signal.aborted) return
        setResolved({ target: chosenTarget, title: title || chosenTarget.id })
        setOptions(loaded)
        if (loaded.kind === 'video') {
          setPlaylist(loaded.initialPlaylist)
          setStartText('00:00:00')
          setEndText(formatTimestamp(loaded.initialPlaylist.totalDuration))
        }
        setPhase('ready')
        return
      }
      let chosenTarget: Exclude<Target, { kind: 'live' }>
      let chosenTitle = title || ''
      let loaded: DownloadOptions
      if (target.kind === 'live') {
        const page = await publicRecordingsPage({ kind: 'videos', login: target.id }, { type: 'ARCHIVE', sort: 'TIME', limit: 48 }, signal)
        const latest = page.items[0]
        if (latest && latest.target.kind === 'video') {
          chosenTarget = latest.target
          chosenTitle = latest.title || chosenTitle || target.id
          loaded = await loadDownloadOptions(chosenTarget, send, signal)
        } else {
          const seed = await liveStreamArchiveSeed(target.id, signal).catch(() => {
            signal.throwIfAborted()
            return undefined
          })
          const probed = seed?.streamId && seed.startSeconds
            ? await probeArchiveByStream({
              login: target.id,
              streamId: seed.streamId,
              startSeconds: seed.startSeconds,
              send,
              signal,
              priorityHosts: extractHostsFromUrls(seed.previewUrls),
              windowBack: 10,
              windowForward: 2,
            })
            : undefined
          if (!probed || !seed?.streamId) throw Error('No public recording available yet.')
          chosenTarget = { kind: 'video', id: seed.streamId, seconds: 0 }
          chosenTitle = chosenTitle || target.id
          loaded = await loadCdnDownloadOptions(probed, send, signal, chosenTarget.id)
        }
      } else {
        chosenTarget = target
        chosenTitle = chosenTitle || target.id
        loaded = await loadDownloadOptions(chosenTarget, send, signal)
      }
      if (signal.aborted) return
      setResolved({ target: chosenTarget, title: chosenTitle })
      setOptions(loaded)
      if (loaded.kind === 'video') {
        setPlaylist(loaded.initialPlaylist)
        setStartText('00:00:00')
        setEndText(formatTimestamp(loaded.initialPlaylist.totalDuration))
      }
      setPhase('ready')
    }
    void run().catch(err => {
      if (signal.aborted) return
      setError(err instanceof Error && err.message ? err.message : 'Download unavailable.')
      setPhase('error')
    })
    return () => controller.abort()
  }, [target.kind, target.id])

  const changeQuality = async (index: number) => {
    setQualityIndex(index)
    if (options?.kind !== 'video') return
    const variant = options.variants[index]
    if (!variant) return
    const controller = new AbortController()
    activeRun.current?.abort()
    activeRun.current = controller
    setPhase('switching')
    setError('')
    try {
      const next = await options.loadPlaylist(variant, controller.signal)
      if (controller.signal.aborted) return
      setPlaylist(next)
      setPhase('ready')
    } catch {
      if (!controller.signal.aborted) {
        setError('Couldn’t load quality playlist.')
        setPhase('ready')
      }
    }
  }

  const parsedStart = parseTimestamp(startText)
  const parsedEnd = parseTimestamp(endText)
  const totalDuration = playlist?.totalDuration ?? 0
  const selectedVariant = options?.kind === 'video' ? options.variants[qualityIndex] : undefined
  const selectedClip = options?.kind === 'clip' ? options.qualities[qualityIndex] : undefined
  const rangeError = options?.kind === 'video' && playlist
    ? parsedStart === undefined || parsedEnd === undefined ? 'Use HH:MM:SS or MM:SS timestamps.'
      : parsedStart >= parsedEnd ? 'Start time must be before end time.'
        : parsedStart >= totalDuration ? 'Start time exceeds video length.'
          : ''
    : ''
  const selection = options?.kind === 'video' && playlist && !rangeError && parsedStart !== undefined && parsedEnd !== undefined
    ? selectSegments(playlist, parsedStart, parsedEnd) : undefined
  const estimatedBytes = selectedVariant && selection
    ? selection.duration * (selectedVariant.bandwidth / 8) : undefined
  const isFullRange = !!playlist && parsedStart === 0 && parsedEnd !== undefined && Math.abs(parsedEnd - Math.floor(totalDuration)) <= 1

  const startDownload = async () => {
    if (!options || !resolved || (options.kind === 'video' && (!playlist || rangeError || !selection))) return
    const ext = options.kind === 'clip' ? 'mp4' : downloadExtension(playlist!.format, selectedVariant?.audioOnly)
    const filename = safeFilename(
      resolved.title,
      resolved.target.id,
      ext,
      options.kind === 'video' && selection ? { start: selection.start, end: selection.end, full: isFullRange } : undefined,
    )
    let writable: WritableSink | undefined
    const picker = (window as SavePickerWindow).showSaveFilePicker
    if (window.top === window && typeof picker === 'function') {
      try {
        const mime = ext === 'mp4' ? 'video/mp4' : ext === 'm4a' ? 'audio/mp4' : ext === 'aac' ? 'audio/aac' : 'video/mp2t'
        const desc = ext === 'mp4' ? 'MP4 video' : ext === 'm4a' ? 'M4A audio' : ext === 'aac' ? 'AAC audio' : 'MPEG-TS video'
        const handle = await picker({
          suggestedName: filename,
          types: [{ description: desc, accept: { [mime]: ['.' + ext] } }],
        })
        writable = await handle.createWritable()
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return
        writable = undefined
      }
    }
    const controller = new AbortController()
    activeRun.current?.abort()
    activeRun.current = controller
    setPhase('downloading')
    setError('')
    setProgress({ done: 0, total: options.kind === 'video' ? selection!.segments.length : 1, bytes: 0, bytesPerSec: 0 })
    try {
      const result = options.kind === 'clip'
        ? await downloadClipFile({
          url: selectedClip!.url, request: options.request, filename, signal: controller.signal, writable, onProgress: setProgress,
        })
        : await downloadVodRange({
          playlist: playlist!, startSec: parsedStart!, endSec: parsedEnd!, request: options.request,
          filename, signal: controller.signal, writable, onProgress: setProgress, audioOnly: selectedVariant?.audioOnly,
        })
      if (result.blob) triggerBlobSave(result.blob, result.filename)
      setSavedLabel(result.filename + ' (' + formatBytes(result.bytes) + ')')
      setPhase('done')
    } catch (err) {
      if (controller.signal.aborted) {
        setPhase('ready')
        return
      }
      setError(err instanceof Error && err.message ? err.message : 'Download failed.')
      setPhase('ready')
    } finally {
      if (activeRun.current === controller) activeRun.current = undefined
    }
  }

  const cancel = () => {
    activeRun.current?.abort()
    activeRun.current = undefined
    setPhase('ready')
  }

  const pct = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0

  return <dialog ref={dialog} class="download-dialog" aria-label="Download video" aria-modal="true"
    onClick={event => {
      if (event.target === event.currentTarget && phase !== 'downloading') endRef.current()
    }}>
    <div class="download-panel" ref={sheet} tabIndex={-1}>
      <div class="download-title">
        <strong>{resolved?.target.kind === 'clip' || target.kind === 'clip' ? 'Download clip' : 'Download VOD'}</strong>
        <button type="button" class="icon-button" aria-label="Close" onClick={() => {
          activeRun.current?.abort()
          endRef.current()
        }}><X size={20} /></button>
      </div>
      {(resolved?.title || title) && <p class="download-name">{resolved?.title || title}</p>}
      {phase === 'loading' && <p class="download-status" role="status">Loading available qualities…</p>}
      {phase === 'error' && <div class="download-status">
        <p role="alert">{error}</p>
        <button type="button" onClick={() => endRef.current()}>Close</button>
      </div>}
      {options && phase !== 'loading' && phase !== 'error' && phase !== 'done' && <>
        <label class="download-field">Quality
          <select aria-label="Download quality" value={qualityIndex} disabled={phase === 'downloading' || phase === 'switching'}
            onChange={event => void changeQuality(Number(event.currentTarget.value))}>
            {options.kind === 'clip'
              ? options.qualities.map((q, i) => <option key={q.url} value={i}>{q.label}</option>)
              : options.variants.map((v, i) => <option key={v.id} value={i}>
                {v.label}{v.bandwidth ? ' · ' + Math.round(v.bandwidth / 1000) + ' kbps' : ''}
              </option>)}
          </select>
        </label>
        {options.kind === 'video' && playlist && <>
          <div class="download-range">
            <label class="download-field">Start
              <div class="download-time-row">
                <input type="text" aria-label="Start time" value={startText} disabled={phase === 'downloading'}
                  onInput={event => setStartText(event.currentTarget.value)} />
                {currentTime && <button type="button" disabled={phase === 'downloading'}
                  onClick={() => setStartText(formatTimestamp(currentTime()))}>Current</button>}
              </div>
            </label>
            <label class="download-field">End
              <div class="download-time-row">
                <input type="text" aria-label="End time" value={endText} disabled={phase === 'downloading'}
                  onInput={event => setEndText(event.currentTarget.value)} />
                {currentTime && <button type="button" disabled={phase === 'downloading'}
                  onClick={() => setEndText(formatTimestamp(currentTime()))}>Current</button>}
              </div>
            </label>
          </div>
          <div class="download-summary">
            <span>{selection
              ? formatTimestamp(selection.duration) + ' · ' + selection.segments.length + (selection.segments.length === 1 ? ' segment' : ' segments') +
                (estimatedBytes ? ' · ~' + formatBytes(estimatedBytes) : '') + ' · .' + downloadExtension(playlist.format, selectedVariant?.audioOnly)
              : 'Full length ' + formatTimestamp(totalDuration)}</span>
            <button type="button" disabled={phase === 'downloading'} onClick={() => {
              setStartText('00:00:00')
              setEndText(formatTimestamp(totalDuration))
            }}>Full VOD</button>
          </div>
        </>}
        {(rangeError || error) && <p class="download-error" role="alert">{rangeError || error}</p>}
        {phase === 'downloading' && progress && <div class="download-progress">
          <progress max={100} value={pct} aria-label="Download progress" />
          <span role="status">
            {options.kind === 'video' ? progress.done + '/' + progress.total + ' segments · ' : ''}
            {formatBytes(progress.bytes)}
            {progress.bytesPerSec > 0 ? ' · ' + formatBytes(progress.bytesPerSec) + '/s' : ''}
          </span>
        </div>}
        <div class="download-actions">
          {phase === 'downloading'
            ? <button type="button" onClick={cancel}>Cancel</button>
            : <button type="button" class="primary" disabled={phase === 'switching' || !!rangeError} onClick={() => void startDownload()}>
              <Download size={16} />Download
            </button>}
        </div>
      </>}
      {phase === 'done' && <div class="download-status">
        <p role="status">Saved {savedLabel}</p>
        <div class="download-actions">
          <button type="button" onClick={() => setPhase('ready')}>Download another</button>
          <button type="button" class="primary" onClick={() => endRef.current()}>Close</button>
        </div>
      </div>}
    </div>
  </dialog>
}
