import { useLayoutEffect } from 'preact/hooks'

/** iOS and Android can shrink just the visual viewport. Keep the send row above the keyboard. */
export const useVisibleViewport = () => {
  useLayoutEffect(() => {
    const root = document.documentElement
    const viewport = window.visualViewport
    if (!viewport) return
    let frame = 0
    let before: number | undefined
    let adjusted: number | undefined
    const update = () => {
      cancelAnimationFrame(frame)
      const focused = document.activeElement
      const typing = focused?.matches('input, textarea, [contenteditable=true]')
      const keyboard = !!typing && viewport.scale === 1 && innerHeight - viewport.height > 100
      root.toggleAttribute('data-keyboard', keyboard)
      if (!keyboard) {
        root.style.removeProperty('--visible-height')
        if (before !== undefined && adjusted === scrollY) window.scrollTo(0, before)
        before = adjusted = undefined
        return
      }
      root.style.setProperty('--visible-height', Math.round(viewport.height) + 'px')
      const composer = focused?.closest('.compose')
      if (!composer) return
      before ??= scrollY
      frame = requestAnimationFrame(() => {
        if (!composer.isConnected) return
        const overlap = composer.getBoundingClientRect().bottom + 6 - viewport.offsetTop - viewport.height
        if (overlap > 0) {
          window.scrollBy(0, Math.ceil(overlap))
          adjusted = scrollY
        }
      })
    }
    viewport.addEventListener('resize', update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener('resize', update)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
      root.removeAttribute('data-keyboard')
      root.style.removeProperty('--visible-height')
    }
  }, [])
}
