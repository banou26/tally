import type { VideoHTMLAttributes } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ArrowRightLeft } from 'lucide-preact'
import type { StreamControls } from './engine'
import type { Source } from './source'

export type VideoGestures = Pick<VideoHTMLAttributes<HTMLVideoElement>, 'onClick' | 'onPointerDown' | 'onDblClick'>
type Props = {
  main: HTMLVideoElement
  stream: StreamControls
  resolve: NonNullable<Source['preview']>
  gestures: VideoGestures
}

/** Keep the regular player running with its original audio. The companion is optional and always muted. */
export const BreakPreview = ({ main, stream, resolve, gestures }: Props) => {
  const element = useRef<HTMLVideoElement>(null)
  const refused = useRef(false)
  const [active, setActive] = useState(false)
  const [ready, setReady] = useState(false)
  const [large, setLarge] = useState(true)

  useLayoutEffect(() => {
    const watch = new AbortController()
    const refresh = () => {
      if (!stream.inBreak) refused.current = false
      const visible = !document.hidden && document.pictureInPictureElement !== main
      const playing = !main.paused && !main.ended && !main.seeking && main.readyState >= 2
      if (!stream.live || !stream.inBreak || refused.current || !visible || !playing) return setActive(false)
      // Don't put today's live picture over a break the viewer has deliberately rewound to.
      const edge = stream.window()?.end
      setActive(edge != null && edge - main.currentTime <= 6)
    }
    const unsubscribe = stream.onChange?.(refresh)
    for (const name of ['playing', 'pause', 'ended', 'seeking', 'seeked', 'enterpictureinpicture', 'leavepictureinpicture']) {
      main.addEventListener(name, refresh, { signal: watch.signal })
    }
    document.addEventListener('visibilitychange', refresh, { signal: watch.signal })
    refresh()
    return () => {
      watch.abort()
      unsubscribe?.()
    }
  }, [main, stream])

  useLayoutEffect(() => {
    const video = element.current
    if (!active || !video) return
    const stop = new AbortController()
    const { signal } = stop
    const fail = () => {
      if (signal.aborted) return
      refused.current = true
      setActive(false)
    }
    let timer = window.setTimeout(fail, 10_000)
    const show = () => {
      if (signal.aborted) return
      clearTimeout(timer)
      setReady(true)
    }
    video.addEventListener('waiting', () => {
      clearTimeout(timer)
      setReady(false)
      timer = window.setTimeout(fail, 4000)
    }, { signal })
    void Promise.all([resolve(signal), import('./picture-hls'), import('../platform')])
      .then(([source, { startPreview }, { default: client }]) => {
        if (!signal.aborted) startPreview(video, source, client.fetch, signal, show, fail)
      }).catch(fail)
    return () => {
      clearTimeout(timer)
      stop.abort()
      video.pause()
      video.removeAttribute('src')
      video.load()
      setReady(false)
      setLarge(true)
    }
  }, [active, resolve])

  if (!active) return null
  return <>
    <video ref={element} class="break-preview" aria-label="Live preview" muted playsInline {...gestures}
      aria-hidden={!ready} data-size={ready ? large ? 'large' : 'small' : undefined} />
    {ready && <button type="button" class="swap-pictures" aria-label="Swap pictures" title="Swap pictures"
      aria-pressed={large} onClick={() => setLarge(!large)}>
      <span>{large ? 'Ad' : 'Live'} <ArrowRightLeft size={14} /></span>
    </button>}
  </>
}
