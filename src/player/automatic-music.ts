import { delay } from '../delay'
import { captureElement, identifyPlayback, type MusicChannel, type Result, type Selection } from './magni-client'
import { musicChanges, musicProfile } from './music-profile'

/**
 * Monitor one eligible, audible player. One local capture at a time, no
 * microphone, no history. Only a music change can pass that same sample to Magni.
 */
export const watchMusic = (video: HTMLVideoElement, provider: Selection, eligible: () => boolean,
  signal: AbortSignal, report: (result?: Result) => void, getChannel?: () => MusicChannel | undefined) => {
  if (signal.aborted) return
  const { decide, reset } = musicChanges()
  const ready = () => !document.hidden && !video.paused && !video.ended && !video.seeking &&
    !video.muted && video.volume > 0 && video.readyState >= 3 && eligible()
  let active: AbortController | undefined
  let disabled = false

  const sample = async (stop: AbortSignal) => {
    const channel = getChannel?.()
    const clip = await captureElement(video, stop).catch(error => {
      if (error !== 'no-audio' && error !== 'sparse' && error !== 'too-short') throw error
    })
    if (stop.aborted || !ready()) return
    const decision = decide(clip ? musicProfile(clip) : undefined, performance.now())
    if (decision !== 'keep') report()
    if (decision !== 'search' || !clip) return
    const result = await identifyPlayback(video, { provider, channel, signal: stop, installedOnly: true, capture: async () => clip })
    // An interrupted lookup has no usable answer. Allow the same music to be
    // recognized after the cooldown when playback resumes.
    if (stop.aborted || !ready()) return reset()
    // A declined installation or service error must not prompt again on a timer.
    disabled = result.status === 'cancelled' || result.status === 'error'
    report(result)
  }

  const monitor = async (stop: AbortSignal) => {
    while (!stop.aborted && !disabled && ready()) {
      await sample(stop)
      if (!disabled) await delay(4000, stop)
    }
  }
  const refresh = () => {
    if (signal.aborted || disabled || !ready()) {
      active?.abort()
      active = undefined
      return
    }
    if (active) return
    const controller = active = new AbortController()
    void monitor(controller.signal).catch(error => {
      if (controller.signal.aborted) return
      disabled = true
      const reason = error === 'unsupported' || error?.name === 'NotSupportedError' ? 'unsupported'
        : error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? 'permission' : 'unreadable'
      report({ status: 'error', reason })
    }).finally(() => { if (active === controller) active = undefined })
  }
  for (const event of ['playing', 'pause', 'ended', 'waiting', 'seeking', 'seeked', 'volumechange', 'emptied', 'timeupdate']) {
    video.addEventListener(event, refresh, { signal })
  }
  document.addEventListener('visibilitychange', refresh, { signal })
  signal.addEventListener('abort', refresh, { once: true })
  refresh()
}
