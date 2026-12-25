import type { VideoHTMLAttributes } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ArrowRightLeft } from 'lucide-preact'
import { fullscreenElement } from '@banou/ponyfill/fullscreen'
import type { StreamControls } from './engine'
import type { Source } from './source'
import type { PlayerAudio } from './audio'
import { hasStreamAudio, keepBreakChoice, previewRequest, type BreakReport } from './breaks'
import { MediaError } from './request'

export type VideoGestures = Pick<VideoHTMLAttributes<HTMLVideoElement>, 'onClick' | 'onPointerDown' | 'onDblClick'>
type Props = {
  main: HTMLVideoElement
  stream: StreamControls
  channel: string
  audio: PlayerAudio
  onPicture: (video?: HTMLVideoElement) => void
  resolve: NonNullable<Source['preview']>
  /** The page knows a recording of this broadcast, which reaches as far back as the viewer does. */
  recorded?: boolean
  gestures: VideoGestures
}

const needsPreview = (main: HTMLVideoElement, stream: StreamControls, audio: PlayerAudio) => {
  // An iPhone's full screen shows this one video. The other picture would only be heard.
  // Safari calls picture in picture full screen too, and that window can change to the other picture.
  if (!document.pictureInPictureElement && fullscreenElement(document, main) === main) return false
  if (!main.ownerDocument.hidden || (document.pictureInPictureElement && main.parentElement?.contains(document.pictureInPictureElement))) return true
  // The primary element is temporarily muted during preparation and while the live feed owns the sound.
  const output = audio.output(main)
  if (output.muted || !output.volume) return false
  return stream.breakReport?.state === 'alternate_playing' ? !!stream.breakReport.audio : hasStreamAudio(stream.metrics?.().codecs)
}

// A browser-initiated PiP request can finish after the large picture has changed.
// Only redirect the inset's own open window. Never open or reclaim a closed one.
const followPicture = (inset: HTMLVideoElement, large: HTMLVideoElement, refused: () => void) => {
  let disposed = false
  let moving = false
  let timer: number | undefined
  const needsMove = () => !disposed && document.pictureInPictureElement === inset && large.isConnected
  const move = async (retry: boolean) => {
    if (moving || !needsMove()) return
    moving = true
    try {
      await large.requestPictureInPicture()
    } catch (error) {
      if (!(error instanceof DOMException) || !['AbortError', 'InvalidStateError'].includes(error.name)) retry = false
    }
    moving = false
    if (!needsMove()) return
    if (!retry) return refused()
    timer = window.setTimeout(() => {
      timer = undefined
      void move(false)
    }, 100)
  }
  const sync = () => {
    if (timer == null && needsMove()) void move(true)
  }
  inset.addEventListener('enterpictureinpicture', sync)
  inset.addEventListener('timeupdate', sync)
  sync()
  return () => {
    disposed = true
    clearTimeout(timer)
    inset.removeEventListener('enterpictureinpicture', sync)
    inset.removeEventListener('timeupdate', sync)
  }
}

/** The main clock, quality controls and rewind history run continuously, including during a handoff. */
export const BreakPreview = ({ main, stream, channel, audio, onPicture, resolve, recorded, gestures }: Props) => {
  const element = useRef<HTMLVideoElement>(null)
  const reachable = useRef(recorded)
  reachable.current = recorded
  const refused = useRef(false)
  // A simultaneous stream usually gets the same break. It is the picture to try only once a recording did not work.
  const unrecorded = useRef(false)
  const [attempt, setAttempt] = useState(0)
  const entered = useRef<number | undefined>(undefined)
  const verify = useRef<(() => void) | undefined>(undefined)
  const [stage, setStage] = useState<'idle' | 'preparing' | 'break'>('idle')
  const active = stage !== 'idle'
  const [ready, setReady] = useState(false)
  const [large, setLarge] = useState(true)
  const [sound, setSound] = useState(false)
  const report = (value: BreakReport) => {
    stream.breakReport = value
    main.dataset.breakState = value.state
  }
  const reset = () => {
    delete main.dataset.breakState
    delete stream.breakReport
  }

  useLayoutEffect(() => {
    const watch = new AbortController()
    let liveSegment: string | undefined
    let waitingOnEdge: number | undefined
    let confirming: number | undefined
    let waitingForPlayback = false
    let warming = false
    const cancelConfirmation = () => {
      clearTimeout(confirming)
      confirming = undefined
      waitingForPlayback = false
    }
    const finish = (restored = false) => {
      cancelConfirmation()
      entered.current = undefined
      const last = stream.breakReport
      if (restored && last?.state === 'alternate_playing') report({ ...last, state: 'original_restored' })
      else if (last?.state === 'alternate_playing' || last?.state === 'ad_detected') reset()
      setStage('idle')
    }
    const refresh = () => {
      const now = stream.broadcast
      const starting = !main.played.length && now?.kind === 'break'
      const presenting = stream.breakReport?.state === 'alternate_playing'
      const settled = !main.seeking && main.readyState >= (presenting ? 3 : 2)
      const chosen = keepBreakChoice(stream.breakReport)
      const continuing = now?.upcoming && chosen
      // Multiple playlist updates can describe one playing fragment. Require two
      // successive live fragments before restoring the main video or allowing a retry.
      const live = settled && !continuing && now?.kind === 'live' ? now.segment : undefined
      const successor = live != null && liveSegment != null && live !== liveSegment
      // The next playlist can land just after the second live label. A repeated or
      // older playlist cannot confirm the return or extend the four-second deadline.
      const pending = successor && chosen ? now?.pendingEdge : undefined
      waitingOnEdge ??= pending
      const waiting = pending != null && waitingOnEdge != null && pending <= waitingOnEdge
      // A brief refill between live fragments suspends confirmation. It cannot
      // erase the first moving fragment or count a paused frame as the next one.
      // Behind the playlist, hls.js also names each fragment a moment after it began.
      const refilling = presenting && !main.seeking && !continuing &&
        (!now || now.kind === 'edge' || (!settled && now.kind === 'live'))
      if (!waiting && !refilling) {
        liveSegment = live
        waitingOnEdge = undefined
      }
      const recovered = successor && !waiting
      // The last programme fragments before a break must not rearm a refused early lookup.
      if (recovered && !warming) {
        unrecorded.current = false
        if (refused.current) {
          refused.current = false
          reset()
        }
      }
      if (settled && !now?.upcoming) warming = false
      const edge = stream.window()?.end
      // A playlist update can move the live target without a seek. Once aligned,
      // the two broadcast clocks determine whether the preview can keep playing.
      if (!stream.live || main.paused || main.ended || !needsPreview(main, stream, audio) || refused.current ||
        ((!reachable.current || unrecorded.current) && (!presenting || main.seeking) && !starting &&
          edge != null && edge - main.currentTime > 6) ||
        Array.from(main.textTracks).some(t => t.mode === 'showing') ||
        stream.settings?.().some(t => t.label === 'Audio track')) return finish()
      if (continuing && settled) return cancelConfirmation()
      if ((starting || settled) && edge != null &&
        (now?.kind === 'break' || (now?.upcoming && entered.current == null))) {
        cancelConfirmation()
        if (stream.pictureRetryAt && Date.now() < stream.pictureRetryAt) return
        warming = now.kind !== 'break'
        setStage(warming ? 'preparing' : 'break')
        if (!warming && entered.current == null) {
          entered.current = performance.now()
          report({ state: 'ad_detected' })
          verify.current?.()
        }
        return
      }
      if (recovered) return finish(true)
      if (entered.current == null) {
        if (settled) setStage('idle')
        return
      }
      // A moving live fragment ends the stall. Give its successor the normal
      // confirmation window once. Repeated updates on the same fragment cannot extend it.
      if (waitingForPlayback && live) cancelConfirmation()
      const state = stream.breakReport?.state
      if (state !== 'alternate_playing' && state !== 'ad_detected') return
      const stalled = main.readyState < 3 || now?.kind === 'edge'
      // A recording goes on by itself, however long the main video waits for data.
      if (stalled && !unrecorded.current) return cancelConfirmation()
      if (confirming != null) return
      waitingForPlayback = stalled && !main.seeking
      confirming = window.setTimeout(() => {
        if (refused.current) return
        refused.current = true
        report({ ...stream.breakReport, state: 'original_fallback', reason: 'Could not confirm live playback' })
        finish()
      }, 4000)
    }
    const unsubscribe = stream.onChange?.(refresh)
    for (const name of ['play', 'playing', 'waiting', 'pause', 'ended', 'seeking', 'seeked', 'timeupdate']) {
      main.addEventListener(name, refresh, { signal: watch.signal })
    }
    // Chromium briefly has no PiP owner between leave and enter. Let the switch
    // finish before deciding a background tab can release its decoder.
    const afterSwitch = () => setTimeout(() => { if (!watch.signal.aborted) refresh() }, 0)
    for (const name of ['enterpictureinpicture', 'leavepictureinpicture']) {
      main.parentElement?.addEventListener(name, afterSwitch, { capture: true, signal: watch.signal })
    }
    main.textTracks.addEventListener('change', refresh, { signal: watch.signal })
    main.addEventListener('volumechange', () => { if (document.hidden) refresh() }, { signal: watch.signal })
    document.addEventListener('visibilitychange', refresh, { signal: watch.signal })
    refresh()
    return () => {
      cancelConfirmation()
      watch.abort()
      unsubscribe?.()
      reset()
    }
  }, [main, stream, audio])

  useLayoutEffect(() => {
    const video = element.current
    if (!active || !video) return
    const stop = new AbortController()
    const { signal } = stop
    const recording = !unrecorded.current
    const fail = (reason: string, error?: unknown) => {
      if (signal.aborted || refused.current) return
      const limited = error instanceof MediaError && error.retryAt
      if (recording && !limited) {
        unrecorded.current = true
        return setAttempt(old => old + 1)
      }
      refused.current = true
      if (limited) {
        stream.pictureRetryAt = limited
        reason = 'Rate limited'
      }
      report({ ...stream.breakReport, state: 'original_fallback', reason })
      setStage('idle')
    }
    // The first break also loads the decoder module. Give that lookup time
    // to finish independently of the short audio hold. The main video keeps playing.
    let timer = window.setTimeout(() => fail('Lookup timed out'), 4500)
    const show = (hasAudio: boolean, offset?: number) => {
      const start = entered.current
      if (start == null || signal.aborted || refused.current || main.paused || !needsPreview(main, stream, audio)) return false
      clearTimeout(timer)
      report({ state: 'alternate_playing', audio: hasAudio, offset, switchMs: Math.round(performance.now() - start) })
      setSound(hasAudio)
      setReady(true)
      return true
    }
    void Promise.all([previewRequest(() => resolve(signal, recording), signal), import('./picture-hls'), import('../platform')])
      .then(([source, { startPreview, startRecording }, { default: client }]) => {
        if (signal.aborted || refused.current) return
        clearTimeout(timer)
        // The first ten seconds of a recording arrive in one piece.
        timer = window.setTimeout(() => fail('Picture timed out'), recording ? 15_000 : 5000)
        const start = recording ? startRecording : startPreview
        verify.current = start(video, source, client.fetch, signal, { main, stream, channel, show, fail }) || undefined
      }).catch(error => fail('Picture unavailable', error))
    return () => {
      clearTimeout(timer)
      verify.current = undefined
      if (document.pictureInPictureElement === video && main.isConnected) void main.requestPictureInPicture().catch(() => {})
      stop.abort()
      video.pause()
      video.removeAttribute('src')
      video.load()
      setReady(false)
      setSound(false)
    }
  }, [active, attempt, resolve, stream, main, channel, audio])

  // A swap lasts for the whole break, also when another picture takes over in it.
  useLayoutEffect(() => () => setLarge(true), [active])

  useLayoutEffect(() => {
    if (stage === 'break' && large && !ready) return audio.hold(main)
  }, [stage, large, ready, audio, main])

  useLayoutEffect(() => {
    const video = element.current
    if (!active || !ready || !video) return
    if (!large) return followPicture(video, main, () => setLarge(true))
    const stopFollowing = followPicture(main, video, () => setLarge(false))
    onPicture(video)
    const restore = sound ? audio.transfer(main, video) : undefined
    return () => {
      stopFollowing()
      restore?.()
      onPicture(undefined)
    }
  }, [active, ready, large, sound, audio, main, onPicture])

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
