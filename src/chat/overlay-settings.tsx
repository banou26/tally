import { useEffect, useMemo, useState } from 'preact/hooks'
import { ChevronDown, Play, Square } from 'lucide-preact'
import { OptionSwitch } from '../feed-settings'
import { Sheet } from '../sheet'
import { MessageStage } from './over-screen'
import { projectMessage } from './overlay-message'
import {
  alignments, durations, emojiAnimations, fonts, overlayDefaults, positions, textAnimations, typeAnimations,
  type OverlayOptions,
} from './overlay-options'
import './overlay-settings.css'

const samples = ['Nice', '🎉 🙌', 'LET’S GO', 'Ready?', 'Amazing!']

// Local examples use the real renderer. Starting or stopping a preview never
// turns on live messages, creates a chat row or sends a message.
const Preview = ({ settings }: { settings: OverlayOptions }) => {
  const [index, setIndex] = useState(0)
  const sample = useMemo(() => {
    const message = projectMessage({
      id: String(index), text: samples[index % samples.length]!, displayName: 'Sky', login: 'sky',
      color: '#bf9bff', userId: '', first: false, emotes: [], badges: [{ set: 'vip', version: '1' }],
    }, new Map(), settings)
    return message ? [{ ...message, ends: 0 }] : []
  }, [index, settings])
  useEffect(() => {
    const timer = window.setTimeout(() => setIndex(i => i + 1), Math.max(sample[0]?.duration ?? 800, settings.slowModeMs))
    return () => clearTimeout(timer)
  }, [sample, settings.slowModeMs])
  return <div class="screen-example"><MessageStage items={sample} settings={settings} /></div>
}

const Choice = <T extends string,>({ label, options, value, change, buttons }: {
  label: string, options: Record<T, string>, value: T, change: (value: T) => void, buttons?: boolean,
}) => {
  const keys = Object.keys(options) as T[]
  return <div class="screen-choice">
    <span>{label}</span>
    {buttons ? <div role="group" aria-label={label}>
      {keys.map(key => <button key={key} type="button" aria-pressed={key === value}
        onClick={() => change(key)}>{options[key]}</button>)}
    </div> : <select aria-label={label} value={value} onChange={event => change(event.currentTarget.value as T)}>
      {keys.map(key => <option key={key} value={key}>{options[key]}</option>)}
    </select>}
  </div>
}

const Range = ({ label, min, max, step, value, change, text }: {
  label: string, min: number, max: number, step: number, value: number, change: (value: number) => void, text: string,
}) => <label class="screen-choice">
  <span>{label}</span>
  <span class="screen-range"><input type="range" aria-label={label} min={min} max={max} step={step}
    value={value} aria-valuetext={text} onInput={event => change(event.currentTarget.valueAsNumber)} />
  <output>{text}</output></span>
</label>

/** The chat room and the player open the same editor, including in fullscreen. */
export const OverlaySettings = ({ settings: s, update, close }: {
  settings: OverlayOptions, update: (patch: Partial<OverlayOptions>) => void, close: () => void,
}) => {
  const [preview, setPreview] = useState(false)
  return <Sheet title="Over-screen messages" close={close} wide>
    <div class="screen-editor">
      <OptionSwitch label="Enable over-screen messages" checked={s.enabled} toggle={() => update({ enabled: !s.enabled })} />
      {preview && <Preview settings={s} />}
      <div class="screen-options">
        <details open>
          <summary>Which messages appear<ChevronDown size={16} /></summary>
          <Range label="Minimum time between messages" value={s.slowModeMs} min={0} max={5000} step={250}
            text={s.slowModeMs ? s.slowModeMs / 1000 + 's' : 'Off'} change={slowModeMs => update({ slowModeMs })} />
          <OptionSwitch label="Hide messages mentioning other viewers" description="Keep mentions of the broadcaster"
            checked={s.hideViewerMentions} toggle={() => update({ hideViewerMentions: !s.hideViewerMentions })} />
          <OptionSwitch label="Hide bot messages" checked={s.hideBots} toggle={() => update({ hideBots: !s.hideBots })} />
          {!s.hideBots && <OptionSwitch label="Hide bot command replies" checked={s.hideBotReplies}
            toggle={() => update({ hideBotReplies: !s.hideBotReplies })} />}
          <label class="screen-choice"><span>Hide messages longer than</span>
            <span><input type="number" aria-label="Hide messages longer than" inputMode="numeric"
              placeholder="No limit" min={1} max={200} value={s.maxWords ?? ''} onInput={event => {
                const n = event.currentTarget.valueAsNumber
                update({ maxWords: Number.isFinite(n) ? Math.max(1, Math.min(200, Math.round(n))) : null })
              }} /> words</span>
          </label>
        </details>
        <details open>
          <summary>Appearance<ChevronDown size={16} /></summary>
          <Choice label="Overlay font" options={fonts} value={s.fontFamily} change={fontFamily => update({ fontFamily })} />
          <Range label="Font size" min={16} max={56} step={2} value={s.fontSizePx}
            text={s.fontSizePx + ' px'} change={fontSizePx => update({ fontSizePx })} />
          <Range label="Overlay opacity" min={0.2} max={1} step={0.01} value={s.opacity}
            text={Math.round(s.opacity * 100) + '%'} change={opacity => update({ opacity })} />
          <OptionSwitch label="Transparent background" checked={s.transparentBackground}
            toggle={() => update({ transparentBackground: !s.transparentBackground })} />
          <OptionSwitch label="Show identity badges" checked={s.showBadges} toggle={() => update({ showBadges: !s.showBadges })} />
          <OptionSwitch label="Show usernames" checked={s.showAuthor} toggle={() => update({ showAuthor: !s.showAuthor })} />
        </details>
        <details open>
          <summary>Animation<ChevronDown size={16} /></summary>
          <Choice label="Message display time" options={durations} buttons value={s.displayTimeMode}
            change={displayTimeMode => update({ displayTimeMode })} />
          {s.displayTimeMode === 'manual' && <Range label="Display duration" min={2} max={15} step={1}
            value={s.displayTimeSec} text={s.displayTimeSec + 's'} change={displayTimeSec => update({ displayTimeSec })} />}
          <Choice label="Text animation" options={textAnimations} value={s.textAnimation} change={textAnimation => update({ textAnimation })} />
          <Choice label="Emoji-only animation" options={emojiAnimations} value={s.emojiAnimation} change={emojiAnimation => update({ emojiAnimation })} />
          <OptionSwitch label="Style by message type" checked={s.styleByType} toggle={() => update({ styleByType: !s.styleByType })} />
          {s.styleByType && (Object.keys(typeAnimations) as (keyof typeof typeAnimations)[]).map(key =>
            <Choice key={key} label={typeAnimations[key]} options={textAnimations} value={s[key]} change={value => update({ [key]: value })} />)}
          <OptionSwitch label="Enlarge emoji-only messages" checked={s.emojiOnlyEnlarged}
            toggle={() => update({ emojiOnlyEnlarged: !s.emojiOnlyEnlarged })} />
        </details>
        <details open>
          <summary>On-screen layout<ChevronDown size={16} /></summary>
          <Range label="Maximum message area" min={10} max={100} step={5} value={s.heightPercent}
            text={s.heightPercent + '%'} change={heightPercent => update({ heightPercent })} />
          <Choice label="Vertical position" options={positions} buttons value={s.verticalPosition}
            change={verticalPosition => update({ verticalPosition })} />
          <Choice label="Horizontal alignment" options={alignments} buttons value={s.horizontalAlign}
            change={horizontalAlign => update({ horizontalAlign })} />
          <OptionSwitch label="Keep clear of subtitles" checked={s.keepClearOfSubtitles}
            toggle={() => update({ keepClearOfSubtitles: !s.keepClearOfSubtitles })} />
        </details>
      </div>
      <div class="screen-options-footer">
        <button type="button" onClick={() => { setPreview(false); update(overlayDefaults) }}>Reset to defaults</button>
        <button type="button" class="primary" aria-pressed={preview} onClick={() => setPreview(!preview)}>
          {preview ? <><Square size={14} />Stop preview</> : <><Play size={14} />Preview messages</>}
        </button>
      </div>
    </div>
  </Sheet>
}
