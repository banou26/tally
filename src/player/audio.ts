import { setMuted } from '@banou/ponyfill/media-element'

/** Saved viewer sound choices independent of transient browser autoplay mute. */
export type AudioPreference = { volume: number, audible: number, muted: boolean }

/** One sound preference per app, synced through explicit viewer actions. A browser’s muted autoplay fallback affects only its video. */
export const playerAudio = (initial?: Partial<AudioPreference>, onChange?: (state: AudioPreference) => void) => {
  const start = initial?.volume
  let volume = typeof start === 'number' && Number.isFinite(start) ? Math.max(0, Math.min(1, Math.round(start * 100) / 100)) : 1
  const saved = initial?.audible
  let audible = typeof saved === 'number' && Number.isFinite(saved) && saved > 0 ? Math.min(1, Math.round(saved * 100) / 100) : (volume || 1)
  let muted = volume === 0 ? true : !!initial?.muted
  let alternate: { main: HTMLVideoElement, picture: HTMLVideoElement } | undefined
  let held: { main: HTMLVideoElement } | undefined
  let preview: { main: HTMLVideoElement, muted: boolean } | undefined
  const target = (video: HTMLVideoElement) => alternate?.main === video ? alternate.picture : video
  const output = (video: HTMLVideoElement) => preview?.main === video
    ? { volume: target(video).volume, muted: preview.muted }
    : held?.main === video ? { volume: video.volume, muted } : target(video)
  const notify = () => onChange?.({ volume, audible, muted })
  // Restore the actual mute, including browser policy. The audible picture can
  // change while the pointer stays on one channel in the sidebar.
  const quietForPreview = (main: HTMLVideoElement) => {
    const next = { main, muted: output(main).muted }
    preview = next
    target(main).muted = true
    return () => {
      if (preview !== next) return
      preview = undefined
      target(main).muted = held?.main === main || next.muted
    }
  }
  // Leave autoplay policy alone. Once playing, silence only the first moments
  // of a confirmed break while its live picture loads. Never persist this mute.
  const hold = (main: HTMLVideoElement) => {
    const current = { main }
    let timer: ReturnType<typeof setTimeout> | undefined
    const quiet = () => {
      if (main.paused || output(main).muted || alternate || held) return
      held = current
      main.muted = true
      timer = setTimeout(release, 1500)
    }
    const release = () => {
      clearTimeout(timer)
      main.removeEventListener('playing', quiet)
      if (held !== current) return
      held = undefined
      main.muted = muted || preview?.main === main
    }
    if (main.played.length) quiet()
    else main.addEventListener('playing', quiet, { once: true })
    return release
  }
  // Only one picture owns the sound. Use the element's actual mute (including autoplay policy),
  // but keep the viewer's persistent volume and mute choices independent of a handoff.
  const transfer = (main: HTMLVideoElement, picture: HTMLVideoElement) => {
    const next = { main, picture }
    // The opening hold can still own the mute. Hand off the viewer's setting and retire that hold
    // before its timer can turn the smaller picture's sound back on.
    const silent = preview?.main === main || output(main).muted
    if (held?.main === main) held = undefined
    const changed = () => main.dispatchEvent(new Event('volumechange'))
    alternate = next
    picture.volume = main.volume
    main.muted = true
    setMuted(picture, silent)
    picture.addEventListener('volumechange', changed)
    changed()
    return () => {
      picture.removeEventListener('volumechange', changed)
      const silent = picture.muted
      picture.muted = true
      if (alternate !== next) return
      alternate = undefined
      main.volume = picture.volume
      main.muted = silent
      changed()
    }
  }
  const apply = (video: HTMLVideoElement) => {
    const current = target(video)
    if (preview?.main === video) preview.muted = muted
    current.volume = volume
    const quiet = held?.main === video || preview?.main === video
    setMuted(current, quiet || muted)
    if (quiet) video.dispatchEvent(new Event('volumechange'))
  }
  const sync = (next: AudioPreference, video?: HTMLVideoElement) => {
    volume = Math.max(0, Math.min(1, Math.round(next.volume * 100) / 100))
    audible = next.audible > 0 ? Math.min(1, Math.round(next.audible * 100) / 100) : (volume || 1)
    muted = volume === 0 ? true : next.muted
    if (video) apply(video)
  }
  const set = (video: HTMLVideoElement, value: number) => {
    volume = Math.max(0, Math.min(1, Math.round(value * 100) / 100))
    if (volume) audible = volume
    muted = volume === 0
    apply(video)
    notify()
  }
  const toggle = (video: HTMLVideoElement) => {
    const out = output(video)
    if (!out.volume) return set(video, audible)
    muted = !out.muted
    apply(video)
    notify()
  }
  // Match the visible slider. Down from silence stays silent. Up starts at five percent.
  const step = (video: HTMLVideoElement, direction: number) => {
    const out = output(video)
    if (out.muted && direction < 0) return
    set(video, (out.muted ? 0 : out.volume) + direction * 0.05)
  }
  return { apply, sync, set, toggle, step, transfer, hold, output, quietForPreview }
}

export type PlayerAudio = ReturnType<typeof playerAudio>
