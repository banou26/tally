/** One in-memory choice per app. A browser’s muted autoplay fallback affects only its video. */
export const playerAudio = () => {
  let volume = 1
  let audible = 1
  let muted = false
  let alternate: { main: HTMLVideoElement, picture: HTMLVideoElement } | undefined
  const output = (video: HTMLVideoElement) => alternate?.main === video ? alternate.picture : video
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
  const set = (video: HTMLVideoElement, value: number) => {
    volume = Math.max(0, Math.min(1, Math.round(value * 100) / 100))
    if (volume) audible = volume
    muted = volume === 0
    apply(output(video))
  }
  const toggle = (video: HTMLVideoElement) => {
    video = output(video)
    if (!video.volume) return set(video, audible)
    muted = !video.muted
    video.muted = muted
  }
  // Match the visible slider. Down from silence stays silent. Up starts at five percent.
  const step = (video: HTMLVideoElement, direction: number) => {
    video = output(video)
    if (video.muted && direction < 0) return
    set(video, (video.muted ? 0 : video.volume) + direction * 0.05)
  }
  return { apply, set, toggle, step, transfer, output }
}

export type PlayerAudio = ReturnType<typeof playerAudio>
