import type { ComponentChildren } from 'preact'
import { Clapperboard, Download, Scissors } from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { liveStreamArchiveSeed } from './catalog'
import { publicRecordingsPage } from './library'
import { extractHostsFromUrls, probeArchiveByStream, type CdnArchive } from './player/cdn-archive'
import {
  downloadClipFile, DownloadError, downloadError, downloadExtension, downloadVodRange, formatBytes, loadCdnDownloadOptions,
  loadDownloadOptions, safeFilename, selectSegments,
  type DownloadOptions, type DownloadProgress, type MediaPlaylist, type WritableSink,
} from './player/download'
import type { StreamControls } from './player/engine'
import type { VodStoryboard } from './player/storyboard'
import { bufferedWindow, rangeAt, rangeBytes, rangeDraft, readRange, recordingBounds, type RangeDraft } from './player/range'
import { RangeEditor, SelectionActions, useRangePreview, type RangeActions } from './player/range-editor'
import { clock, type SeekWindow } from './replay'
import { Sheet } from './sheet'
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

type RangeProps = RangeActions & {
  title?: string
  close: () => void
}

export const RangePanel = ({ heading, label, title, close, busy, children }: {
  heading: string, label: string, title?: string, close: () => void, busy?: boolean, children: ComponentChildren,
}) => <Sheet title={heading} label={label} close={close} busy={busy} wide>
  <div class="download-panel">
    {title && <strong class="download-name">{title}</strong>}
    {children}
  </div>
</Sheet>

/** Trim a private moment from this player's live buffer. A live timestamp never identifies a download. */
export const LiveRangeDialog = ({ video, stream, title, close, initialRange, saveSelection, signIn, makeClip }: RangeProps & {
  video: HTMLVideoElement
  stream: StreamControls
  /** Only for a viewer without a Twitch account here. */
  signIn?: { disabled: boolean, onClick: () => void }
  /** Takes a part of the broadcast, in seconds since it began. */
  makeClip: (moment: SeekWindow) => void
}) => {
  const [bounds, setBounds] = useState(() => bufferedWindow(video, stream))
  const [draft, setDraft] = useState<RangeDraft | undefined>(() => initialRange && rangeDraft(initialRange))
  useEffect(() => {
    const refresh = () => {
      const next = bufferedWindow(video, stream)
      setBounds(old => old?.start === next?.start && old?.end === next?.end ? old : next)
      if (next) setDraft(old => old ?? rangeDraft(rangeAt(next, video.currentTime)))
    }
    refresh()
    const stop = stream.onChange?.(refresh)
    video.addEventListener('timeupdate', refresh)
    return () => {
      stop?.()
      video.removeEventListener('timeupdate', refresh)
    }
  }, [video, stream])
  const { cut, error } = bounds && draft ? readRange(draft, bounds) : {}
  // The player drops what lies a minute back, which a sign-in can take. Twitch still has it.
  const { cut: moment } = bounds && draft ? readRange(draft, { ...bounds, start: 0 }) : {}
  const preview = useRangePreview(bounds && draft ? video : undefined, cut)
  const accept = (start: number, end: number, action: () => void) => {
    const current = bufferedWindow(video, stream)
    if (!current || start < current.start || end > current.end) return setBounds(current)
    action()
  }
  return <RangePanel label="Clip a moment" heading="Clip a moment" title={title} close={close}>
    {bounds && draft ? <>
      <RangeEditor live bounds={bounds} draft={draft} cut={cut} change={setDraft} playhead={() => video.currentTime}
        video={video} preview={preview} />
      {error && <p class="download-error" role="alert">{error}</p>}
      {cut && <div class="download-summary"><strong><Scissors size={17} />{clock(cut.end - cut.start)}</strong></div>}
      <SelectionActions cut={cut} preview={preview && { ...preview, play: () => cut && accept(cut.start, cut.end, preview.play) }}
        saveSelection={saveSelection && ((name, start, end) => accept(start, end, () => { close(); saveSelection(name, start, end) }))} />
      {stream.elapsed && <div class="download-actions">
        <button type="button" disabled={!moment} {...signIn ?? { onClick: () => {
          const began = video.currentTime - (stream.elapsed?.now ?? NaN)
          if (moment) makeClip({ start: moment.start - began, end: moment.end - began })
        } }}><Clapperboard size={16} />{signIn ? 'Sign in to make a Twitch clip' : 'Make a Twitch clip'}</button>
      </div>}
    </> : <p role="status">No rewind available yet.</p>}
  </RangePanel>
}

/** Download VODs, highlights, clips, resolved CDN archives, or a live channel's latest recording. */
export const DownloadDialog = ({ target, archive, title, currentTime, video, storyboard, close, initialRange, saveSelection }: RangeProps & {
  target: Target
  archive?: CdnArchive
  currentTime?: () => number
  video?: HTMLVideoElement
  storyboard?: VodStoryboard
}) => {
  const activeRun = useRef<AbortController | undefined>(undefined)
  const [resolved, setResolved] = useState<{ target: Exclude<Target, { kind: 'live' }>, title: string }>()
  const [options, setOptions] = useState<DownloadOptions>()
  const [playlist, setPlaylist] = useState<MediaPlaylist>()
  const [qualityIndex, setQualityIndex] = useState(0)
  const [draft, setDraft] = useState<RangeDraft>({ start: '', end: '' })
  const [phase, setPhase] = useState<'loading' | 'ready' | 'switching' | 'downloading' | 'done' | 'error'>('loading')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<DownloadProgress>()
  const [savedLabel, setSavedLabel] = useState('')
  const playhead = currentTime ?? (video && (() => video.currentTime))
  const initialize = (media: MediaPlaylist) => {
    setPlaylist(media)
    const bounds = recordingBounds(media.totalDuration)
    setDraft(rangeDraft(initialRange ?? rangeAt(bounds, video ? playhead?.() : undefined)))
  }
  useLayoutEffect(() => () => activeRun.current?.abort(), [])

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
        if (loaded.kind === 'video') initialize(loaded.initialPlaylist)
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
          if (!probed || !seed?.streamId) throw new DownloadError('No public recording available yet.')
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
      if (loaded.kind === 'video') initialize(loaded.initialPlaylist)
      setPhase('ready')
    }
    void run().catch(err => {
      if (signal.aborted) return
      setError(downloadError(err, 'Download unavailable.'))
      setPhase('error')
    })
    return () => controller.abort()
  }, [target.kind, target.id])

  const changeQuality = async (index: number) => {
    if (options?.kind !== 'video') return setQualityIndex(index)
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
      setQualityIndex(index)
      if (isFullRange) setDraft(rangeDraft(recordingBounds(next.totalDuration)))
      setPlaylist(next)
      setPhase('ready')
    } catch {
      if (!controller.signal.aborted) {
        setError('Couldn’t load quality playlist.')
        setPhase('ready')
      }
    }
  }

  const bounds = recordingBounds(playlist?.totalDuration ?? 0)
  const { cut, error: rangeError } = playlist ? readRange(draft, bounds) : {}
  const selectedVariant = options?.kind === 'video' ? options.variants[qualityIndex] : undefined
  const selectedClip = options?.kind === 'clip' ? options.qualities[qualityIndex] : undefined
  const selection = playlist && cut ? selectSegments(playlist, cut.start, cut.end) : undefined
  const estimatedBytes = selection && rangeBytes(selection.duration, selectedVariant?.bandwidth)
  const isFullRange = cut?.start === 0 && cut.end === bounds.end
  const locked = phase === 'downloading' || phase === 'switching'
  const preview = useRangePreview(options?.kind === 'video' && playlist && !locked && phase === 'ready' ? video : undefined, cut)

  const startDownload = async () => {
    if (locked || !options || !resolved || (options.kind === 'video' && (!playlist || !selection?.segments.length))) return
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
          playlist: playlist!, startSec: cut!.start, endSec: cut!.end, request: options.request,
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
      setError(downloadError(err, 'Download failed. Try again.'))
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

  const clip = resolved?.target.kind === 'clip' || target.kind === 'clip'
  return <RangePanel label="Download video" heading={clip ? 'Download clip' : 'Choose a range'}
    title={resolved?.title || title} close={close} busy={phase === 'downloading'}>
    {phase === 'loading' && <p class="download-status" role="status">Loading available qualities…</p>}
    {phase === 'error' && <div class="download-status">
      <p role="alert">{error}</p>
      <button type="button" onClick={close}>Close</button>
    </div>}
    {options && phase !== 'loading' && phase !== 'error' && phase !== 'done' && <>
      {options.kind === 'video' && playlist && <>
        <small class="download-length">Recording · {clock(bounds.end)}</small>
        <RangeEditor bounds={bounds} draft={draft} cut={cut} change={setDraft} playhead={playhead}
          storyboard={storyboard} preview={preview} disabled={locked} />
      </>}
      {(rangeError || error) && <p class="download-error" role="alert">{rangeError || error}</p>}
      <label class="download-field download-quality">Quality
        <select aria-label="Download quality" value={qualityIndex} disabled={locked}
          onChange={event => void changeQuality(Number(event.currentTarget.value))}>
          {options.kind === 'clip'
            ? options.qualities.map((q, i) => <option key={q.url} value={i}>{q.label}</option>)
            : options.variants.map((v, i) => <option key={v.id} value={i}>
              {v.label}{v.bandwidth > 0 && Number.isFinite(v.bandwidth) ? ' · ' + Math.round(v.bandwidth / 1000) + ' kbps' : ''}
            </option>)}
        </select>
      </label>
      {phase === 'switching' ? <p role="status">Loading quality…</p> : cut && selection && playlist && <>
        <div class="download-summary" role="status">
          <strong><Scissors size={17} />{clock(cut.end - cut.start)} · {estimatedBytes
            ? 'About ' + formatBytes(estimatedBytes) : 'Size unknown (no bitrate)'}</strong>
          <small>{selection.segments.length} {selection.segments.length === 1 ? 'segment' : 'segments'}
            {' · .' + downloadExtension(playlist.format, selectedVariant?.audioOnly)}
            {(Math.abs(cut.start - selection.start) > .01 || Math.abs(cut.end - selection.end) > .01) &&
              ' · File from ' + clock(selection.start) + ' to ' + clock(selection.end)}</small>
        </div>
        {!locked && <SelectionActions cut={cut} preview={preview}
          saveSelection={saveSelection && ((name, start, end) => { close(); saveSelection(name, start, end) })} />}
      </>}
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
          : <button type="button" class={saveSelection && !clip ? '' : 'primary'}
            disabled={locked || !!rangeError} onClick={() => void startDownload()}>
            <Download size={16} />Download
          </button>}
      </div>
    </>}
    {phase === 'done' && <div class="download-status">
      <p role="status">Saved {savedLabel}</p>
      <div class="download-actions">
        <button type="button" onClick={() => setPhase('ready')}>Download another</button>
        <button type="button" class="primary" onClick={close}>Close</button>
      </div>
    </div>}
  </RangePanel>
}
