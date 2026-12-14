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
  const output = (video: HTMLVideoElement) => alternate?.main === video ? alternate.picture : video
  const notify = () => onChange?.({ volume, audible, muted })
  // Only one picture owns the sound. Use the element's actual mute (including autoplay policy),
  // but keep the viewer's persistent volume and mute choices independent of a handoff.
  const transfer = (main: HTMLVideoElement, picture: HTMLVideoElement) => {
    const next = { main, picture }
    const silent = main.muted
    const changed = () => main.dispatchEvent(new Event('volumechange'))
    alternate = next
    picture.volume = main.volume
    main.muted = true
    picture.muted = silent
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
    video.volume = volume
    video.muted = muted
  }
  const sync = (next: AudioPreference, video?: HTMLVideoElement) => {
    volume = Math.max(0, Math.min(1, Math.round(next.volume * 100) / 100))
    audible = next.audible > 0 ? Math.min(1, Math.round(next.audible * 100) / 100) : (volume || 1)
    muted = volume === 0 ? true : next.muted
    if (video) apply(output(video))
  }
  const set = (video: HTMLVideoElement, value: number) => {
    volume = Math.max(0, Math.min(1, Math.round(value * 100) / 100))
    if (volume) audible = volume
    muted = volume === 0
    apply(output(video))
    notify()
  }
  const toggle = (video: HTMLVideoElement) => {
    video = output(video)
    if (!video.volume) return set(video, audible)
    muted = !video.muted
    video.muted = muted
    notify()
  }
  // Match the visible slider. Down from silence stays silent. Up starts at five percent.
  const step = (video: HTMLVideoElement, direction: number) => {
    video = output(video)
    if (video.muted && direction < 0) return
    set(video, (video.muted ? 0 : video.volume) + direction * 0.05)
  }
  return { apply, sync, set, toggle, step, transfer, output }
}

export type PlayerAudio = ReturnType<typeof playerAudio>
