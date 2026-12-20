import { Bookmark, Minus, Play, Plus, ZoomIn, ZoomOut } from 'lucide-preact'
import { useState } from 'preact/hooks'
import { clock, type SeekWindow } from '../replay'
import { storyboardFrameAt, type VodStoryboard } from './storyboard'
import { rangeDraft, resizeRange, zoomRange, type RangeDraft } from './range'

type EditorProps = {
  bounds: SeekWindow
  draft: RangeDraft
  change: (value: RangeDraft) => void
  cut?: SeekWindow
  live?: boolean
  disabled?: boolean
  playhead?: () => number
  storyboard?: VodStoryboard
}

const Filmstrip = ({ storyboard, span, cut }: Pick<EditorProps, 'storyboard' | 'cut'> & { span: SeekWindow }) => {
  const [missing, setMissing] = useState(false)
  const length = span.end - span.start
  const percent = (time: number) => 100 * (time - span.start) / length + '%'
  const count = storyboard && !missing ? 7 : 4
  return <div class="range-strip" aria-hidden="true">
    {Array.from({ length: count }, (_, index) => {
      const time = span.start + length * index / count
      const frame = storyboard && !missing && storyboardFrameAt(storyboard, time)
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
  </div>
}

/** One selection for the handles, typed times, playhead shortcuts and presets. Never start a file transfer here. */
export const RangeEditor = ({ bounds, draft, change, cut, live, disabled, playhead, storyboard }: EditorProps) => {
  const [full, setFull] = useState(false)
  const [drag, setDrag] = useState<SeekWindow>()
  const zoom = !live && cut ? zoomRange(bounds, cut) : bounds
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
    <div class="range-zoom">
      <span>{clock(span.start)} to {clock(span.end)}</span>
      {!live && zoom.end - zoom.start < duration && <button type="button" disabled={disabled} onClick={() => setFull(!full)}>
        {full ? <><ZoomIn size={15} />Zoom in</> : <><ZoomOut size={15} />Full timeline</>}
      </button>}
    </div>
    <Filmstrip span={span} cut={cut} storyboard={storyboard} />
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
      <button type="button" disabled={disabled} aria-pressed={cut?.start === bounds.start && cut.end === bounds.end}
        onClick={() => change(rangeDraft(bounds))}>{live ? 'Full buffer' : 'Full video'}</button>
    </div>
  </div>
}

/** Preview uses the page's existing decoder. Saving creates an in-memory marker independent of file downloads. */
export type RangeActions = {
  initialRange?: SeekWindow
  onPreview?: (start: number, end: number) => void
  saveSelection?: (name: string, start: number, end: number) => void
}

/** Offer actions only when the calling page can resolve this exact media timeline. */
export const SelectionActions = ({ cut, onPreview, saveSelection }: RangeActions & { cut?: SeekWindow }) =>
  onPreview || saveSelection ? <div class="selection-actions">
    {onPreview && <button type="button" disabled={!cut} onClick={() => cut && onPreview(cut.start, cut.end)}>
      <Play size={16} fill="currentColor" />Preview
    </button>}
    {saveSelection && <button type="button" class="primary" disabled={!cut}
      onClick={() => cut && saveSelection(clock(cut.start) + ' to ' + clock(cut.end), cut.start, cut.end)}>
      <Bookmark size={16} />Save selection
    </button>}
  </div> : null
