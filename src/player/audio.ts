/** One in-memory choice per app. A browser’s muted autoplay fallback affects only its video. */
export const playerAudio = () => {
  let volume = 1
  let audible = 1
  let muted = false
  const apply = (video: HTMLVideoElement) => {
    video.volume = volume
    video.muted = muted
  }
  const set = (video: HTMLVideoElement, value: number) => {
    volume = Math.max(0, Math.min(1, Math.round(value * 100) / 100))
    if (volume) audible = volume
    muted = volume === 0
    apply(video)
  }
  const toggle = (video: HTMLVideoElement) => {
    if (!video.volume) return set(video, audible)
    muted = !video.muted
    video.muted = muted
  }
  // Match the visible slider. Down from silence stays silent. Up starts at five percent.
  const step = (video: HTMLVideoElement, direction: number) => {
    if (video.muted && direction < 0) return
    set(video, (video.muted ? 0 : video.volume) + direction * 0.05)
  }
  return { apply, set, toggle, step }
}

export type PlayerAudio = ReturnType<typeof playerAudio>
