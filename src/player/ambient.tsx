import { useCollection } from '../collection'
import { createPortal } from 'preact/compat'
import { useLayoutEffect, useMemo, useRef } from 'preact/hooks'
import {
  AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT, AMBIENT_SPREAD_MIN, AMBIENT_SPREAD_MAX,
  ambientBarOpacity, ambientOpacity, supportsCanvasFilter,
} from '@banou/media-player/ambient'
import { fullscreenElement } from '@banou/ponyfill/fullscreen'
import { ambientLayout, ambientRenderer, type AmbientOptions } from './ambient-options'
import './ambient.css'

export { ambientDefaults, type AmbientOptions } from './ambient-options'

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
    <label>Spread<input type="range" aria-label="Ambient spread" value={options.spread} min={AMBIENT_SPREAD_MIN} max={AMBIENT_SPREAD_MAX}
      aria-valuetext={options.spread + '%'} onInput={event => change({ ...options, spread: event.currentTarget.valueAsNumber })} />
      <span>{options.spread}%</span></label>
  </div>}
</>

/** Subscribe only the picture filling the player. Tally controls visibility and the library owns every frame read. */
export const Ambient = ({ video, options }: { video: HTMLVideoElement, options: AmbientOptions }) => {
  const layer = useRef<HTMLCanvasElement>(null)
  const anchor = useRef<HTMLDivElement>(null)
  const matte = useRef<HTMLCanvasElement>(null)
  const { settings } = useCollection()
  const { area, fill, spread } = options
  const enabled = options.enabled && !settings.reduce
  const { glow, bars } = useMemo(() => ambientLayout(options), [area, fill, spread])
  const fullPage = area === 'full-page'
  const target = document.getElementById('app')
  // A sticky phone player creates its own stacking context. Anchor the outer glow behind
  // the whole app so the player can never paint light over the stream title or controls.
  const place = () => {
    if (fullPage || !anchor.current || !video.parentElement) return
    const { left, top, width, height } = video.getBoundingClientRect()
    Object.assign(anchor.current.style, {
      left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px',
    })
  }
  useLayoutEffect(place)
  useLayoutEffect(() => {
    const canvas = layer.current
    const inner = matte.current
    const stage = video.parentElement
    if (!canvas || !stage || !enabled) return
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const controller = new AbortController()
    const { signal } = controller
    let inView = false
    let stop: (() => void) | undefined

    const sync = () => {
      const state = {
        enabled: inView && !document.hidden && !video.ended && video.readyState > 0,
        reducedMotion: motion.matches,
        fullscreen: !!fullscreenElement(document, video),
        docked: stage.hasAttribute('data-pip') || (!!document.pictureInPictureElement && stage.contains(document.pictureInPictureElement)),
      }
      const opacity = ambientOpacity(state)
      // A seek can leave only metadata for several seconds. Stop reading
      // frames but keep the last canvas visible, just as we do on pause.
      if (!opacity || video.paused || video.seeking || video.readyState < 2) {
        stop?.()
        stop = undefined
        if (!opacity) {
          canvas.removeAttribute('data-lit')
          inner?.removeAttribute('data-lit')
        }
        return
      }
      if (stop) return
      const unsubscribe = ambientRenderer.subscribeAmbientVideo(video, canvas, 'glow', fill, glow.filterSpec, fullPage)
      const unsubscribeBars = inner && bars && ambientRenderer.subscribeAmbientVideo(video, inner, 'bars', fill, bars)
      canvas.style.opacity = String(Math.min(0.95, opacity * glow.opacityScale))
      canvas.setAttribute('data-lit', '')
      if (inner && bars) {
        inner.style.opacity = String(ambientBarOpacity({ ...state, hasFrame: true }))
        inner.setAttribute('data-lit', '')
      }
      stop = () => {
        unsubscribeBars?.()
        unsubscribe()
      }
    }
    const observer = new IntersectionObserver(entries => {
      inView = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.5
      sync()
    }, { threshold: 0.5 })
    observer.observe(video)
    const resize = fullPage ? undefined : new ResizeObserver(place)
    resize?.observe(video)
    if (!fullPage) {
      window.addEventListener('resize', place, { signal })
      window.addEventListener('scroll', place, { signal, passive: true })
    }
    for (const event of ['playing', 'pause', 'seeking', 'seeked', 'ended', 'emptied', 'loadeddata', 'webkitbeginfullscreen', 'webkitendfullscreen']) {
      video.addEventListener(event, sync, { signal })
    }
    for (const event of ['enterpictureinpicture', 'leavepictureinpicture']) {
      stage.addEventListener(event, sync, { signal, capture: true })
    }
    const pipObserver = new MutationObserver(sync)
    pipObserver.observe(stage, { attributes: true, attributeFilter: ['data-pip'] })
    document.addEventListener('visibilitychange', sync, { signal })
    document.addEventListener('fullscreenchange', sync, { signal })
    motion.addEventListener('change', sync, { signal })
    return () => {
      controller.abort()
      pipObserver.disconnect()
      observer.disconnect()
      resize?.disconnect()
      stop?.()
      canvas.removeAttribute('data-lit')
      inner?.removeAttribute('data-lit')
    }
  }, [video, enabled, fullPage, glow, bars, fill, target])

  if (!enabled || !target) return null
  const baked = supportsCanvasFilter()
  const { position, top, right, bottom, left, mask, bleed } = glow
  const size = { width: AMBIENT_SAMPLE_WIDTH, height: AMBIENT_SAMPLE_HEIGHT, 'aria-hidden': true } as const
  return <>
    {createPortal(<div class="ambient-surface" data-area={area} aria-hidden="true">
      <div ref={anchor} class="ambient-anchor">
        <div class="ambient-glow" style={{ position, top, right, bottom, left, maskImage: mask, '--ambient-bleed': bleed }}>
          <canvas ref={layer} class="ambient-layer" {...size} style={{ filter: baked ? 'none' : glow.filter }} />
        </div>
      </div>
    </div>, target)}
    {bars && <div class="ambient-bars" aria-hidden="true">
      <canvas ref={matte} {...size} style={{ filter: baked ? 'none' : ambientRenderer.formatAmbientFilter(bars) }} />
    </div>}
  </>
}
