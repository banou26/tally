import { X } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import type { StreamControls } from './engine'

type FrameSample = { time: number, frames: number }
type Props = { video: HTMLVideoElement, stream: StreamControls, close: () => void }

const speed = (bps?: number) => bps && bps > 0 && Number.isFinite(bps) ? Math.round(bps / 1000) + ' kbps' : undefined
const delay = (s?: number) => s != null && Number.isFinite(s) && s >= 0 ? s.toFixed(2) + ' s' : undefined
const dimensions = (width: number, height: number) => width && height ? width + ' × ' + height : undefined

const sample = (video: HTMLVideoElement, stream: StreamControls, last?: FrameSample) => {
  let ahead = 0
  const { buffered, currentTime } = video
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= currentTime && currentTime <= buffered.end(i)) ahead = buffered.end(i) - currentTime
  }
  const quality = video.getVideoPlaybackQuality?.()
  const time = performance.now()
  const frames = quality && quality.totalVideoFrames - quality.droppedVideoFrames
  const fps = last && frames != null && frames >= last.frames && time > last.time
    ? Math.round((frames - last.frames) * 1000 / (time - last.time)) : undefined
  const metrics = stream.metrics?.()
  const surface = video.parentElement ?? video
  const picture = surface.querySelector<HTMLVideoElement>('video.break-preview[data-size]')
  const rows = {
    'Video resolution': dimensions(video.videoWidth, video.videoHeight),
    'Live preview': picture && dimensions(picture.videoWidth, picture.videoHeight),
    'Player size': dimensions(surface.clientWidth, surface.clientHeight),
    FPS: fps,
    'Dropped frames': quality && quality.droppedVideoFrames + ' / ' + quality.totalVideoFrames,
    'Buffer size': delay(ahead),
    'Live latency': delay(metrics?.latency),
    'Target latency': delay(metrics?.targetLatency),
    'Latency mode': stream.live && stream.lowLatency != null ? stream.lowLatency ? 'Low' : 'Normal' : undefined,
    Bitrate: speed(metrics?.bitrate),
    'Download speed': speed(metrics?.download),
    Codecs: metrics?.codecs,
    'Playback rate': video.playbackRate + '×',
  }
  return { rows, last: frames != null ? { time, frames } : undefined }
}

/** Sample only the active video and its engine while the stats panel is visible. */
export const VideoStats = ({ video, stream, close }: Props) => {
  const [data, setData] = useState(() => sample(video, stream))
  useEffect(() => {
    let timer: number | undefined
    const sync = () => {
      clearInterval(timer)
      if (document.hidden) return
      setData(sample(video, stream))
      timer = window.setInterval(() => setData(last => sample(video, stream, last.last)), 1000)
    }
    document.addEventListener('visibilitychange', sync)
    sync()
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [video, stream])
  return <section class="video-stats" aria-label="Video Stats">
    <div class="stats-title"><strong>Video Stats</strong>
      <button type="button" class="icon-button" aria-label="Close video stats" title="Close" onClick={close}><X size={18} /></button>
    </div>
    <dl>{Object.entries(data.rows).map(([key, value]) => value != null && value !== '' &&
      <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
  </section>
}
