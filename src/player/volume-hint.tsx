import { Volume1, Volume2, VolumeX } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import './volume-hint.css'

/** Brief feedback for a local adjustment, using the audible level even when the speaker is muted. */
export const useVolumeHint = (level: number) => {
  const [visible, setVisible] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const reveal = () => {
    clearTimeout(timer.current)
    setVisible(true)
    timer.current = window.setTimeout(() => setVisible(false), 950)
  }
  const Icon = !level ? VolumeX : level < .5 ? Volume1 : Volume2
  return {
    reveal,
    hint: visible && <span class="volume-hint" aria-hidden="true"><Icon size={19} />{Math.round(level * 100)}%</span>,
  }
}
