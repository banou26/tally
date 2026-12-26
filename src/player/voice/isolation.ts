import { createMediaElementSource } from '@banou/ponyfill/web-audio'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import worklet from './voice-worklet.js?url&no-inline'

type Phase = 'off' | 'loading' | 'on' | 'stopped'
export type VoiceControl = { phase: Phase, change: (on: boolean) => void }
type VideoRef = { current: HTMLVideoElement | null }

// A media element can only enter Web Audio once in its lifetime. Tally owns both elements, also when
// a new channel remounts the playback store. Off keeps them connected directly to the speakers.
const route = (videos: HTMLVideoElement[], changed: (phase: Phase) => void) => {
  const context = new AudioContext({ sampleRate: 48_000 })
  const mix = context.createGain()
  mix.connect(context.destination)
  const routed = new Set<HTMLVideoElement>()
  let run: AbortController | undefined
  let loaded: Promise<void> | undefined

  const resume = () => {
    if (context.state === 'suspended' && routed.size) void context.resume().catch(() => {})
  }
  context.addEventListener('statechange', resume)

  const change = (on: boolean) => {
    run?.abort()
    if (!on) return changed('off')
    const current = run = new AbortController()
    const { signal } = current
    changed('loading')
    const stop = () => {
      if (signal.aborted) return
      current.abort()
      changed('stopped')
    }
    const timer = setTimeout(stop, 30_000)
    let worker: Worker | undefined
    let node: AudioWorkletNode | undefined
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      worker?.terminate()
      if (node) {
        mix.disconnect()
        mix.connect(context.destination)
        node.port.postMessage('stop')
        node.port.close()
        node.disconnect()
      }
    }, { once: true })

    const start = async () => {
      if (context.sampleRate !== 48_000) return stop()
      // Start with the user's press, but leave the original sound alone until every part is ready.
      const running = context.resume()
      loaded ??= context.audioWorklet.addModule(worklet).catch(error => { loaded = undefined; throw error })
      const { port1, port2 } = new MessageChannel()
      signal.addEventListener('abort', () => port1.close(), { once: true })
      const ready = new Promise<void>(resolve => {
        worker = new Worker(new URL('./voice-worker.ts', import.meta.url), { type: 'module' })
        worker.onmessage = event => event.data === 'ready' ? resolve() : stop()
        worker.onerror = stop
        worker.onmessageerror = stop
        worker.postMessage(port2, [port2])
      })
      await Promise.all([running, loaded, ready])
      if (signal.aborted) return
      if (context.state !== 'running') return stop()
      node = new AudioWorkletNode(context, 'tally-voice', {
        channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2],
      })
      node.onprocessorerror = stop
      node.port.onmessage = stop
      node.port.postMessage({ port: port1 }, [port1])
      const gate = context.createGain()
      node.connect(gate).connect(context.destination)
      signal.addEventListener('abort', () => gate.disconnect(), { once: true })
      let previous: HTMLVideoElement | undefined
      const refresh = () => {
        const playing = videos.find(video => !video.muted && video.volume && !video.paused && !video.seeking && !video.ended)
        // Mute immediately, including samples already in the delayed path. A seek or a picture swap
        // must never bring sound from the previous position back into the next one.
        gate.gain.value = playing ? 1 : 0
        if (playing === previous) return
        previous = playing
        node!.port.postMessage({ active: !!playing })
      }
      for (const video of videos) {
        if (!routed.has(video)) {
          createMediaElementSource(context, video).connect(mix)
          routed.add(video)
        }
        for (const event of ['volumechange', 'play', 'playing', 'pause', 'ended', 'emptied', 'seeking', 'seeked']) {
          video.addEventListener(event, refresh, { signal })
        }
      }
      refresh()
      mix.disconnect()
      mix.connect(node)
      clearTimeout(timer)
      changed('on')
    }
    void start().catch(stop)
  }

  return {
    change,
    dispose: () => {
      run?.abort()
      context.removeEventListener('statechange', resume)
      void context.close().catch(() => {})
    },
  }
}

/** The switch belongs to the mounted player, including both pictures during a live break. */
export const useVoice = (main: VideoRef, second: VideoRef): VoiceControl | undefined => {
  const [phase, setPhase] = useState<Phase>('off')
  const audio = useRef<ReturnType<typeof route>>(undefined)
  useLayoutEffect(() => () => audio.current?.dispose(), [])
  const media = HTMLMediaElement.prototype
  if (typeof AudioContext === 'undefined' || typeof AudioWorkletNode === 'undefined' ||
    typeof Worker === 'undefined' || typeof WebAssembly === 'undefined' ||
    !('captureStream' in media || 'mozCaptureStream' in media)) return
  return {
    phase,
    change: on => {
      try {
        audio.current ??= route([main.current!, second.current!], setPhase)
        audio.current.change(on)
      } catch { setPhase('stopped') }
    },
  }
}
