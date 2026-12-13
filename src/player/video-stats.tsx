import { X } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import type { StreamControls } from './engine'

type FrameSample = { time: number, frames: number }
type Props = { video: HTMLVideoElement, stream: StreamControls, close: () => void }

const speed = (bps?: number) => bps && bps > 0 && Number.isFinite(bps) ? Math.round(bps / 1000) + ' kbps' : undefined
const delay = (s?: number) => s != null && Number.isFinite(s) && s >= 0 ? s.toFixed(2) + ' s' : undefined
const dimensions = (width: number, height: number) => width && height ? width + ' × ' + height : undefined

const sample = (video: HTMLVideoElement, stream: StreamControls, fps?: number) => {
  let ahead = 0
  const { buffered, currentTime } = video
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= currentTime && currentTime <= buffered.end(i)) ahead = buffered.end(i) - currentTime
  }
  const quality = video.getVideoPlaybackQuality?.()
  const metrics = stream.metrics?.()
  const surface = video.parentElement ?? video
  const picture = surface.querySelector<HTMLVideoElement>('video.break-preview[data-size]')
  const report = stream.breakReport
  return {
    'Video resolution': dimensions(video.videoWidth, video.videoHeight),
    'Live preview': picture && dimensions(picture.videoWidth, picture.videoHeight),
    'Break playback': report && ({
      ad_detected: 'Checking', alternate_playing: picture?.dataset.size === 'small' ? 'Original with live inset' :
        report.audio ? 'Live video and audio' : 'Live video',
      original_fallback: 'Original', original_restored: 'Restored',
    })[report.state],
    'Switch time': report?.switchMs != null ? report.switchMs + ' ms' : undefined,
    'Clock difference': report?.offset != null ? Math.round(report.offset * 1000) + ' ms' : undefined,
    'Fallback reason': report?.reason,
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
}

/** Sample only the active video and its engine while the stats panel is visible. */
export const VideoStats = ({ video, stream, close }: Props) => {
  const [rows, setRows] = useState(() => sample(video, stream))
  useEffect(() => {
    let timer: number | undefined
    let callback: number | undefined
    let previous: FrameSample | undefined
    const update = (time: number, frames: number) => {
      const fps = previous && frames >= previous.frames && time > previous.time
        ? Math.round((frames - previous.frames) * 1000 / (time - previous.time)) : undefined
      previous = { time, frames }
      setRows(sample(video, stream, fps))
    }
    const tick = () => {
      if (video.paused || video.ended || callback !== undefined) {
        previous = undefined
        setRows(sample(video, stream, 0))
      } else if (video.requestVideoFrameCallback) {
        // Seeking can decode a burst of frames. Measure what reached the compositor, once per second.
        callback = video.requestVideoFrameCallback((_, frame) => {
          callback = undefined
          update(frame.presentationTime, frame.presentedFrames)
        })
      } else {
        const quality = video.getVideoPlaybackQuality?.()
        if (quality) update(performance.now(), quality.totalVideoFrames - quality.droppedVideoFrames)
        else setRows(sample(video, stream))
      }
    }
    const cancel = () => {
      clearInterval(timer)
      if (callback !== undefined) video.cancelVideoFrameCallback(callback)
      callback = undefined
      previous = undefined
    }
    const sync = () => {
      cancel()
      if (document.hidden) return
      tick()
      timer = window.setInterval(tick, 1000)
    }
    document.addEventListener('visibilitychange', sync)
    video.addEventListener('pause', sync)
    video.addEventListener('playing', sync)
    sync()
    return () => {
      cancel()
      document.removeEventListener('visibilitychange', sync)
      video.removeEventListener('pause', sync)
      video.removeEventListener('playing', sync)
    }
  }, [video, stream])
  return <section class="video-stats" aria-label="Video Stats">
    <div class="stats-title"><strong>Video Stats</strong>
      <button type="button" class="icon-button" aria-label="Close video stats" title="Close" onClick={close}><X size={18} /></button>
    </div>
    <dl>{Object.entries(rows).map(([key, value]) => value != null && value !== '' &&
      <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
  </section>
}
