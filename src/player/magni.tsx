import type { PlayerPhase } from './player'

import { useLayoutEffect, useState } from 'preact/hooks'

type ClipRequest = {
  port: MessagePort
  signal: AbortSignal
  finish: (result: string | ArrayBuffer) => void
}

const playing = (video: HTMLVideoElement | undefined): video is HTMLVideoElement =>
  !!video && !video.paused && !video.ended && video.readyState >= 2

const record = async (video: HTMLVideoElement, request: ClipRequest) => {
  request.signal.throwIfAborted()
  const player = video as HTMLVideoElement & { captureStream?: () => MediaStream, mozCaptureStream?: () => MediaStream }
  const capture = player.captureStream ?? player.mozCaptureStream
  if (!capture || typeof MediaRecorder === 'undefined') throw Error('Capture unavailable')
  const stream = capture.call(player)
  try {
    const track = stream.getAudioTracks().find(t => t.enabled && t.readyState === 'live')
    if (!track) throw Error('No audio')
    for (const picture of stream.getVideoTracks()) picture.stop()
    const recorder = new MediaRecorder(new MediaStream([track]), { mimeType: 'audio/webm;codecs=opus' })
    const parts: Blob[] = []
    const stop = () => { if (recorder.state !== 'inactive') recorder.stop() }
    const timer = setTimeout(stop, 8_000)
    const until = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)])
    try {
      await new Promise<void>((resolve, reject) => {
        until.throwIfAborted()
        until.addEventListener('abort', () => reject(until.reason), { once: true })
        recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data) }
        recorder.onerror = () => reject(Error('Recording failed'))
        recorder.onstop = () => resolve()
        recorder.start()
        request.port.postMessage('listening')
      })
      request.signal.throwIfAborted()
      const clip = new Blob(parts)
      if (!clip.size || clip.size > 1_048_576) throw Error('Invalid clip')
      return await clip.arrayBuffer()
    } finally {
      clearTimeout(timer)
      stop()
    }
  } finally {
    for (const track of stream.getTracks()) track.stop()
  }
}

/** One viewer-approved clip for the Magni website directly framing a public Tally player. */
export const MagniShare = ({ phase, published, output }: {
  phase: PlayerPhase, published: boolean, output: () => HTMLVideoElement | undefined,
}) => {
  const [request, setRequest] = useState<ClipRequest>()
  const [step, setStep] = useState<'waiting' | 'ask' | 'recording'>('waiting')
  useLayoutEffect(() => {
    let pending: ClipRequest | undefined
    const receive = (event: MessageEvent) => {
      if (event.origin !== 'https://magni.fkn.app' || event.source !== parent || parent !== top ||
        event.data?.type !== 'magni:listen@1' || event.ports.length !== 1) return
      const port = event.ports[0]!
      pending?.finish('changed')
      const task = new AbortController()
      // Magni allows 45 seconds for playback, 60 to approve, then 13 for the recording.
      const timeout = setTimeout(() => finish('unavailable'), 125_000)
      const finish = (result: string | ArrayBuffer) => {
        if (task.signal.aborted) return
        clearTimeout(timeout)
        task.abort()
        port.postMessage(result, result instanceof ArrayBuffer ? [result] : [])
        port.close()
        pending = undefined
        setRequest(undefined)
      }
      port.onmessage = message => { if (message.data === 'cancel') finish('changed') }
      port.postMessage('ready')
      pending = { port, signal: task.signal, finish }
      setStep('waiting')
      setRequest(pending)
    }
    window.addEventListener('message', receive)
    return () => {
      window.removeEventListener('message', receive)
      pending?.finish('changed')
    }
  }, [])

  useLayoutEffect(() => {
    if (!request) return
    if (phase === 'offline') return request.finish('offline')
    if (phase !== 'active' || !published) {
      if (step !== 'waiting' || ['failed', 'ended', 'unavailable', 'stalled', 'active'].includes(phase)) request.finish('unavailable')
      return
    }
    if (step !== 'waiting') return
    const watch = new AbortController()
    const offer = () => {
      if (request.signal.aborted || !playing(output())) return
      watch.abort()
      request.port.postMessage('consent')
      setStep('ask')
    }
    // HLS reports an active player when the playlist arrives, before the first frame can play.
    for (const event of ['playing', 'timeupdate']) {
      window.addEventListener(event, offer, { capture: true, signal: watch.signal })
    }
    offer()
    return () => watch.abort()
  }, [request, phase, published, step])

  if (!request || step === 'waiting' || phase !== 'active' || !published) return null
  const recording = step === 'recording'
  const share = async () => {
    const video = output()
    if (!playing(video)) return request.finish('idle')
    setStep('recording')
    const { signal } = request
    video.addEventListener('pause', () => { if (!video.ended) request.finish('idle') }, { signal })
    video.addEventListener('emptied', () => request.finish('changed'), { signal })
    video.addEventListener('volumechange', () => { if (video !== output()) request.finish('changed') }, { signal })
    try {
      const bytes = await record(video, request)
      request.finish(output() === video ? bytes : 'changed')
    } catch {
      request.finish('unavailable')
    }
  }

  return <div class="magni-share" role="group" aria-label="Identify music">
    <span>{recording ? 'Sharing audio with Magni…' : 'Share player audio with Magni?'}</span>
    {!recording && <button type="button" class="primary" onClick={() => void share()}>Share 8 seconds</button>}
    <button type="button" onClick={() => request.finish('declined')}>{recording ? 'Stop sharing' : 'Not now'}</button>
  </div>
}
