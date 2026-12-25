import type { ComponentChildren } from 'preact'
import { Bookmark, ChevronDown, ChevronUp, Minus, Play, Plus, Square, ZoomIn, ZoomOut } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { clock, type SeekWindow } from '../replay'
import { storyboardFrameAt, type VodStoryboard } from './storyboard'
import { rangeDraft, resizeRange, zoomRange, type RangeDraft } from './range'
import { previewSelection } from '../watch-history'
import { liveSample } from './seek-images'

type EditorProps = {
  bounds: SeekWindow
  draft: RangeDraft
  change: (value: RangeDraft) => void
  cut?: SeekWindow
  live?: boolean
  disabled?: boolean
  playhead?: () => number
  storyboard?: VodStoryboard
  video?: HTMLVideoElement
  preview?: ReturnType<typeof useRangePreview>
}

/** The preview borrows playback only on request. Changing either endpoint ends that preview. */
export const useRangePreview = (video?: HTMLVideoElement, cut?: SeekWindow) => {
  const [shown, setShown] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(video?.currentTime)
  const canvas = useRef<HTMLCanvasElement>(null)
  const cancel = useRef<(() => void) | undefined>(undefined)
  const stop = () => {
    if (!cancel.current) return
    cancel.current()
    cancel.current = undefined
    video?.pause()
    setPlaying(false)
  }
  useLayoutEffect(() => stop, [video, cut?.start, cut?.end])
  useLayoutEffect(() => {
    if (!video || !shown) return
    const node = canvas.current
    const context = node?.getContext('2d')
    if (!node || !context) return
    const draw = () => {
      if (video.readyState < 2 || video.seeking || !video.videoWidth || !video.videoHeight) return
      const scale = Math.min(node.width / video.videoWidth, node.height / video.videoHeight)
      const width = video.videoWidth * scale, height = video.videoHeight * scale
      context.clearRect(0, 0, node.width, node.height)
      context.drawImage(video, (node.width - width) / 2, (node.height - height) / 2, width, height)
    }
    const tick = () => { setTime(video.currentTime); draw() }
    const events = ['loadeddata', 'seeked', 'timeupdate', 'pause', 'resize']
    for (const name of events) video.addEventListener(name, tick)
    tick()
    let id: number | undefined
    const frame = () => { draw(); id = video.requestVideoFrameCallback(frame) }
    if (playing && video.requestVideoFrameCallback) id = video.requestVideoFrameCallback(frame)
    return () => {
      if (id !== undefined) video.cancelVideoFrameCallback(id)
      for (const name of events) video.removeEventListener(name, tick)
    }
  }, [video, shown, playing, !!cut])
  const play = () => {
    if (!video || !cut) return
    if (playing) return stop()
    setShown(true)
    setPlaying(true)
    cancel.current = previewSelection(video, cut, () => {
      cancel.current = undefined
      setPlaying(false)
    })
  }
  return video ? { shown, playing, canvas, time, play, toggle: () => { stop(); setShown(!shown) } } : undefined
}

const Filmstrip = ({ storyboard, video, span, cut, time: playhead }:
  Pick<EditorProps, 'storyboard' | 'cut' | 'video'> & { span: SeekWindow, time?: number }) => {
  const [missing, setMissing] = useState(false)
  const length = span.end - span.start
  const percent = (time: number) => 100 * (time - span.start) / length + '%'
  const count = (storyboard || video) && !missing ? 7 : 4
  return <div class="range-strip" aria-hidden="true">
    {Array.from({ length: count }, (_, index) => {
      const time = span.start + length * index / count
      const sample = video && liveSample(video, time, time + length / count)
      const frame = !missing && (sample ? { url: sample, width: 192, height: 108, cols: 1, rows: 1, col: 0, row: 0 }
        : storyboard && storyboardFrameAt(storyboard, time))
      return <span key={index}>{frame ? <b class="strip-frame" style={{ aspectRatio: frame.width + ' / ' + frame.height }}>
        <img alt="" referrerPolicy="no-referrer" src={frame.url}
        onError={() => setMissing(true)}
        style={{
          width: frame.cols * 100 + '%',
          height: frame.rows * 100 + '%',
          transform: 'translate(' + -100 * frame.col / frame.cols + '%, ' + -100 * frame.row / frame.rows + '%)',
        }} /></b> : clock(time)}</span>
    })}
    {cut && <i style={{ left: percent(cut.start), width: 100 * (cut.end - cut.start) / length + '%' }} />}
    {playhead !== undefined && playhead >= span.start && playhead <= span.end &&
      <b class="range-playhead" style={{ left: percent(playhead) }} />}
  </div>
}

/** One selection for the handles, typed times, playhead shortcuts and presets. Never start a file transfer here. */
export const RangeEditor = ({ bounds, draft, change, cut, live, disabled, playhead, storyboard, video, preview }: EditorProps) => {
  const [full, setFull] = useState(!!live)
  const [drag, setDrag] = useState<SeekWindow>()
  const zoom = cut ? zoomRange(bounds, cut, live ? 10 : undefined) : bounds
  const span = drag ?? (full ? bounds : zoom)
  const handles = cut ?? bounds
  const adjust = (side: keyof SeekWindow, value: number) => {
    if (!Number.isFinite(value)) return
    const low = side === 'start' ? bounds.start : handles.start + 1
    const high = side === 'end' ? bounds.end : handles.end - 1
    change({ ...draft, [side]: clock(Math.max(low, Math.min(high, Math.floor(value)))) })
  }
  const duration = bounds.end - bounds.start
  const sides = ['start', 'end'] as const
  return <div class="range-editor">
    {preview?.shown && <div class="range-picture">
      <canvas width={640} height={360} ref={preview.canvas} role="img" aria-label="Selection preview" />
      <time>{clock(preview.time ?? 0)}</time>
    </div>}
    <div class="range-zoom">
      <span>{clock(span.start)} to {clock(span.end)}</span>
      {zoom.end - zoom.start < duration && <button type="button" disabled={disabled}
        onClick={() => setFull(!full)}>
        {full ? <><ZoomIn size={15} />Zoom in</> : <><ZoomOut size={15} />Full timeline</>}
      </button>}
      {preview && <button type="button" aria-expanded={preview.shown} onClick={preview.toggle}>
        {preview.shown ? <><ChevronUp size={15} />Hide preview</> : <><ChevronDown size={15} />Show preview</>}
      </button>}
    </div>
    <Filmstrip span={span} cut={cut} storyboard={storyboard} video={live ? video : undefined}
      time={preview?.shown ? preview.time : undefined} />
    <div class="range-handles">
      {sides.map(side => <input type="range" key={side} aria-label={side === 'start' ? 'Start of selection' : 'End of selection'}
        min={span.start} max={span.end} step={1} disabled={disabled} value={handles[side]} aria-valuetext={clock(handles[side])}
        onPointerDown={() => setDrag(span)} onPointerUp={() => setDrag(undefined)} onPointerCancel={() => setDrag(undefined)}
        onBlur={() => setDrag(undefined)} onInput={event => adjust(side, event.currentTarget.valueAsNumber)} />)}
    </div>
    <div class="download-range">
      {sides.map(side => {
        const label = side === 'start' ? 'Start' : 'End'
        return <div key={side}>
          <label class="download-field">{label}
            <input type="text" aria-label={label + ' time'} value={draft[side]} disabled={disabled}
              onInput={event => change({ ...draft, [side]: event.currentTarget.value })} />
          </label>
          <div class="download-time-row">
            <button type="button" aria-label={'Subtract one second from ' + side} disabled={disabled}
              onClick={() => adjust(side, handles[side] - 1)}><Minus size={14} /></button>
            {playhead && <button type="button" aria-label={'Set ' + side + ' to playhead'} disabled={disabled}
              onClick={() => adjust(side, playhead())}>Playhead</button>}
            <button type="button" aria-label={'Add one second to ' + side} disabled={disabled}
              onClick={() => adjust(side, handles[side] + 1)}><Plus size={14} /></button>
          </div>
        </div>
      })}
    </div>
    <div class="range-presets">
      {(live ? [10, 20, 30, 60] : [15, 30, 60, 300]).map(seconds => <button type="button" key={seconds}
        aria-pressed={!!cut && cut.end - cut.start === seconds} disabled={disabled || seconds > duration}
        onClick={() => change(rangeDraft(resizeRange(bounds, handles.start, seconds)))}>
        {seconds >= 60 ? seconds / 60 + ' min' : seconds + ' s'}
      </button>)}
      {/* The editor of a Twitch clip is live too, but has no player and so no buffer. */}
      {(video || !live) && <button type="button" disabled={disabled} aria-pressed={cut?.start === bounds.start && cut.end === bounds.end}
        onClick={() => change(rangeDraft(bounds))}>{live ? 'Full buffer' : 'Full video'}</button>}
    </div>
  </div>
}

/** Preview uses the page's existing decoder. Saving creates an in-memory marker independent of file downloads. */
export type RangeActions = {
  initialRange?: SeekWindow
  saveSelection?: (name: string, start: number, end: number) => void
}

/** Offer actions only when the calling page can resolve this exact media timeline. */
export const SelectionActions = ({ cut, preview, saveSelection, children }: RangeActions & Pick<EditorProps, 'cut' | 'preview'> & {
  children?: ComponentChildren
}) =>
  preview || saveSelection || children ? <div class="selection-actions">
    {preview && <button type="button" disabled={!cut} onClick={preview.play}>
      {preview.playing ? <><Square size={15} fill="currentColor" />Stop preview</> : <><Play size={16} fill="currentColor" />Preview</>}
    </button>}
    {saveSelection && <button type="button" class="primary" disabled={!cut}
      onClick={() => cut && saveSelection(clock(cut.start) + ' to ' + clock(cut.end), cut.start, cut.end)}>
      <Bookmark size={16} />Save selection
    </button>}
    {children}
  </div> : null
