import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import './picture-window.css'

type DocumentPiP = { requestWindow: (options: { width: number, height: number }) => Promise<Window> }

/** A document window is a page of its own. Until somebody presses something in it, nothing starts there with sound, and a video that gets its
 * sound back or another volume stops. The tab has been pressed, so all this happens there, and what plays goes on in the window. */
const borrowPress = (video: HTMLVideoElement) => {
  const inTab = <T,>(act: () => T) => {
    const { ownerDocument, parentNode, nextSibling } = video
    if (ownerDocument === document || ownerDocument.defaultView?.navigator.userActivation.hasBeenActive) return act()
    document.body.append(video)
    try { return act() } finally { parentNode!.insertBefore(video, nextSibling) }
  }
  const { play, muted, volume } = Object.getOwnPropertyDescriptors(HTMLMediaElement.prototype)
  const setInTab = ({ get, set }: PropertyDescriptor) =>
    ({ configurable: true, get, set: (value: unknown) => inTab(() => set!.call(video, value)) })
  Object.defineProperties(video, {
    play: { configurable: true, value: () => inTab(() => play.value!.call(video)) },
    muted: setInTab(muted),
    volume: setInTab(volume),
  })
}

/** A document window can carry the chat overlay with the original MediaSource.
 * Chromium also exposes the API inside frames, where opening it always fails. */
export const usePictureWindow = (element: { current: HTMLVideoElement | null }, second: { current: HTMLVideoElement | null },
  picture?: HTMLVideoElement, changed?: (floating?: HTMLVideoElement) => void) => {
  const [child, setChild] = useState<Window>()
  const pending = useRef<AbortController | undefined>(undefined)
  useLayoutEffect(() => {
    const main = element.current!
    const other = second.current!
    // After a break the small window goes back to the main video. That one has to load first when the stream broke off, or for another channel.
    const giveBack = () => {
      if (document.pictureInPictureElement !== other || !main.readyState) return
      void main.requestPictureInPicture().catch(() => document.exitPictureInPicture()).catch(() => {})
    }
    other.addEventListener('emptied', giveBack)
    main.addEventListener('loadedmetadata', giveBack)
    return () => {
      other.removeEventListener('emptied', giveBack)
      main.removeEventListener('loadedmetadata', giveBack)
      pending.current?.abort()
      // A window does not close with the video that it shows. It would stay there, black.
      if (main.parentElement?.contains(document.pictureInPictureElement)) void document.exitPictureInPicture().catch(() => {})
    }
  }, [])
  const api: DocumentPiP | undefined = changed && window.top === window ? Reflect.get(window, 'documentPictureInPicture') : undefined
  const toggle = () => {
    const video = element.current
    const stage = video?.parentElement
    if (!video || !stage) return
    if (pending.current) return pending.current.abort()
    const floating = document.pictureInPictureElement
    if (floating && stage.contains(floating)) {
      void document.exitPictureInPicture().catch(() => {})
      return
    }
    const native = () => {
      if (document.pictureInPictureEnabled && video.isConnected) {
        const large = picture?.isConnected ? picture : video
        void large.requestPictureInPicture().catch(() => {})
      }
    }
    if (!api?.requestWindow || !changed) return native()
    const request = new AbortController()
    const { signal } = request
    pending.current = request
    signal.addEventListener('abort', () => { pending.current = undefined }, { once: true })
    window.addEventListener('pagehide', () => request.abort(), { signal })
    const ratio = video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9
    const width = ratio < 1 ? 315 : 560
    void api.requestWindow({ width, height: Math.min(560, Math.round(width / ratio)) }).then(pip => {
      if (signal.aborted || !stage.isConnected || pip.closed) {
        request.abort()
        pip.close()
        return
      }
      const target = pip.document
      const back = document.createElement('button')
      back.type = 'button'
      back.className = 'picture-return'
      back.textContent = 'Return video to tab'
      const close = () => request.abort()
      signal.addEventListener('abort', () => {
        if (back.parentNode) back.replaceWith(stage)
        setChild(undefined)
        changed(undefined)
        pip.close()
      }, { once: true })
      pip.addEventListener('pagehide', close, { once: true })
      back.addEventListener('click', close, { signal })
      target.title = 'Tally'
      target.documentElement.className = 'picture-window'
      target.documentElement.toggleAttribute('data-reduce', document.documentElement.hasAttribute('data-reduce'))
      // Reuse the loaded rules. The separate window may not be able to load
      // a second copy from the package host, even when the tab could.
      for (const sheet of document.styleSheets) {
        if (sheet.disabled) continue
        try {
          const style = target.createElement('style')
          style.media = sheet.media.mediaText
          style.textContent = Array.from(sheet.cssRules, rule => rule.cssText).join('\n')
          target.head.append(style)
        } catch {
          if (sheet.href) target.head.append(Object.assign(target.createElement('link'), { rel: 'stylesheet', href: sheet.href }))
        }
      }
      for (const video of [element.current!, second.current!]) borrowPress(video)
      stage.before(back)
      target.body.append(stage)
      setChild(pip)
      changed(video)
    }).catch(() => {
      if (signal.aborted) return
      request.abort()
      native()
    })
  }
  return { child, toggle, available: !!(document.pictureInPictureEnabled || api?.requestWindow || child) }
}
