import { createPortal } from 'preact/compat'
import { useEffect, useRef } from 'preact/hooks'
import { paintAmbient, sampleHeight, sampleWidth, type AmbientOptions } from './ambient-sample'
import './ambient.css'

export { ambientDefaults, type AmbientOptions } from './ambient-sample'

const areas = {
  around: 'Around player', sides: 'Sides only', 'top-bottom': 'Top & bottom', 'full-page': 'Full page',
}
const colors = {
  edge: 'Edge match', stretch: 'Full frame', average: 'Average color', vivid: 'Vivid',
}

/** Player menu controls. Toggling the effect retains the selected coloring and spread. */
export const AmbientSettings = ({ options, change }: { options: AmbientOptions, change: (next: AmbientOptions) => void }) => <>
  <label>Ambient mode<input type="checkbox" checked={options.enabled}
    onChange={event => change({ ...options, enabled: event.currentTarget.checked })} /></label>
  {options.enabled && <div class="ambient-options">
    <label>Area<select aria-label="Ambient area" value={options.area}
      onChange={event => change({ ...options, area: event.currentTarget.value as AmbientOptions['area'] })}>
      {Object.entries(areas).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <label>Color<select aria-label="Ambient color" value={options.fill}
      onChange={event => change({ ...options, fill: event.currentTarget.value as AmbientOptions['fill'] })}>
      {Object.entries(colors).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <label>Spread<input type="range" aria-label="Ambient spread" value={options.spread} min={25} max={200}
      aria-valuetext={options.spread + '%'} onInput={event => change({ ...options, spread: event.currentTarget.valueAsNumber })} />
      <span>{options.spread}%</span></label>
  </div>}
</>

/** Light the margins of the existing player, without an extra media source or a page-sized blur. */
export const Ambient = ({ video, options }: { video: HTMLVideoElement, options: AmbientOptions }) => {
  const layer = useRef<HTMLCanvasElement>(null)
  const settings = useRef(options)
  settings.current = options
  useEffect(() => {
    const canvas = layer.current
    const ctx = canvas?.getContext('2d', { willReadFrequently: true })
    if (!canvas || !ctx || !options.enabled) return
    const output = ctx.createImageData(canvas.width, canvas.height)
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const stop = new AbortController()
    const { signal } = stop
    let inView = false
    let timer: number | undefined
    let callback: number | undefined

    const cancel = () => {
      clearTimeout(timer)
      if (callback !== undefined) video.cancelVideoFrameCallback(callback)
      timer = callback = undefined
    }
    const allowed = () => !signal.aborted && inView && !motion.matches && !document.hidden &&
      !document.fullscreenElement && document.pictureInPictureElement !== video
    const sample = () => {
      timer = callback = undefined
      if (!allowed() || video.paused || video.seeking || video.ended || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return
      try {
        const picture = video.parentElement?.querySelector<HTMLVideoElement>('video.break-preview[data-size="large"]') ?? video
        ctx.drawImage(picture, 0, 0, sampleWidth, sampleHeight)
        const frame = ctx.getImageData(0, 0, sampleWidth, sampleHeight)
        const lit = canvas.hasAttribute('data-lit')
        paintAmbient(frame.data, output, { width: canvas.clientWidth, height: canvas.clientHeight }, picture.getBoundingClientRect(),
          { width: picture.videoWidth, height: picture.videoHeight }, settings.current, lit ? 0.55 : 1)
        ctx.putImageData(output, 0, 0)
        if (!lit) canvas.setAttribute('data-lit', '')
      } catch {
        canvas.removeAttribute('data-lit')
        return
      }
      // Ask for a decoded frame only after the interval, even on high frame rate streams.
      timer = window.setTimeout(() => {
        if (video.requestVideoFrameCallback) callback = video.requestVideoFrameCallback(sample)
        else sample()
      }, 120)
    }
    const sync = () => {
      cancel()
      if (!allowed() || video.ended || video.seeking || video.readyState < 2) canvas.removeAttribute('data-lit')
      else if (!video.paused) sample()
    }
    const observer = new IntersectionObserver(entries => {
      inView = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.5
      sync()
    }, { threshold: 0.5 })
    observer.observe(video)
    for (const event of ['playing', 'pause', 'seeking', 'seeked', 'ended', 'emptied', 'enterpictureinpicture', 'leavepictureinpicture']) {
      video.addEventListener(event, sync, { signal })
    }
    video.addEventListener('waiting', cancel, { signal })
    document.addEventListener('visibilitychange', sync, { signal })
    document.addEventListener('fullscreenchange', sync, { signal })
    motion.addEventListener('change', sync, { signal })
    return () => {
      stop.abort()
      observer.disconnect()
      cancel()
    }
  }, [video, options.enabled])

  // The player clips its controls. Keep the light behind the app, outside that clipping box.
  return options.enabled && createPortal(
    <canvas class="ambient-layer" ref={layer} aria-hidden="true" width={64} height={36} />, document.getElementById('app')!,
  )
}
