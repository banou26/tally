import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { createCompositePip, detectPipMode, type CompositePipController, type PipMode } from './pip-composite'
import './picture-window.css'

/** Manage native browser PiP (`window` on Chromium, `burn-in` on Firefox, `direct` on iOS WebKit). */
export const usePictureWindow = (
  element: { current: HTMLVideoElement | null },
  second: { current: HTMLVideoElement | null },
  picture?: HTMLVideoElement,
) => {
  const [mode] = useState<PipMode | null>(() => detectPipMode())
  const [activeMode, setActiveMode] = useState<PipMode>()
  const [hint, setHint] = useState(false)
  const [mirror, setMirror] = useState<HTMLVideoElement>()
  const controllerRef = useRef<CompositePipController | undefined>(undefined)
  const pictureRef = useRef(picture)
  const busyRef = useRef(false)
  pictureRef.current = picture

  useLayoutEffect(() => {
    controllerRef.current?.setPicture(picture)
  }, [picture])

  useLayoutEffect(() => {
    const main = element.current!
    const other = second.current!
    // After a break, a direct/browser-initiated PiP window returns to the main video once it has metadata.
    const giveBack = () => {
      if (document.pictureInPictureElement !== other || !main.readyState) return
      void main.requestPictureInPicture().catch(() => document.exitPictureInPicture()).catch(() => {})
    }
    const syncDirect = () => {
      if (controllerRef.current?.isActive()) return
      const current = document.pictureInPictureElement
      setActiveMode(current && (current === main || current === other) ? 'direct' : undefined)
    }
    other.addEventListener('emptied', giveBack)
    main.addEventListener('loadedmetadata', giveBack)
    for (const video of [main, other]) {
      video.addEventListener('enterpictureinpicture', syncDirect)
      video.addEventListener('leavepictureinpicture', syncDirect)
    }
    return () => {
      other.removeEventListener('emptied', giveBack)
      main.removeEventListener('loadedmetadata', giveBack)
      for (const video of [main, other]) {
        video.removeEventListener('enterpictureinpicture', syncDirect)
        video.removeEventListener('leavepictureinpicture', syncDirect)
      }
      controllerRef.current?.destroy()
      controllerRef.current = undefined
      if (main.parentElement?.contains(document.pictureInPictureElement)) {
        void document.exitPictureInPicture().catch(() => {})
      }
    }
  }, [])

  const toggle = () => {
    const main = element.current
    const other = second.current
    const stage = main?.parentElement
    if (!main || !other || !stage || busyRef.current) return

    const existing = controllerRef.current
    if (existing?.isActive()) {
      existing.exit()
      controllerRef.current = undefined
      setMirror(undefined)
      setActiveMode(undefined)
      setHint(false)
      return
    }

    const floating = document.pictureInPictureElement
    if (floating && stage.contains(floating)) {
      void document.exitPictureInPicture().catch(() => {})
      return
    }

    const openDirect = () => {
      if (!document.pictureInPictureEnabled || !main.isConnected) return
      const current = pictureRef.current
      const large = current?.isConnected && current.readyState >= 2 ? current : main
      void large.requestPictureInPicture().catch(() => {})
    }

    if (mode !== 'window' && mode !== 'burn-in') return openDirect()

    busyRef.current = true
    const controller = createCompositePip({
      main,
      second: other,
      stage,
      mode,
      getPicture: () => pictureRef.current,
      onActiveChange: next => {
        setActiveMode(next ? mode : undefined)
        if (!next && controllerRef.current === controller) {
          controllerRef.current = undefined
          setMirror(undefined)
        }
      },
      onHintChange: setHint,
    })
    controllerRef.current = controller
    void controller.enter().then(() => {
      if (controllerRef.current === controller) setMirror(controller.getMirror())
    }).catch(() => {
      if (controllerRef.current === controller) {
        controller.destroy()
        controllerRef.current = undefined
        setMirror(undefined)
      }
      if (mode === 'window') openDirect()
    }).finally(() => {
      busyRef.current = false
    })
  }

  return { mode, active: !!activeMode, activeMode, hint, mirror, toggle, available: !!(mode || activeMode) }
}
