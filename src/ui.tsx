import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Check, Link2 } from 'lucide-preact'

/** Home link shared by the directory and the player overlay. */
export const Logo = () => <a class="brand" href="#/" aria-label="Tally home" title="Tally home">
  <svg width="31" height="32" viewBox="0 0 32 34" aria-hidden="true">
    <path fill="var(--mark)" d="M1 2h30v24H20l-7 6H9v-6H1Z" />
    <path d="M8 8v12M13.3 8v12M18.7 8v12M24 8v12" stroke="white" stroke-width="2.2" stroke-linecap="round" />
    <path d="M5 19 27 9" stroke="white" stroke-width="2.2" stroke-linecap="round" />
  </svg>
  <b>Tally</b>
</a>

/** Twitch accepts the channel accent as a hint. Keep text and icon foregrounds independent of it. */
export const Avatar = ({ src, name, size = 40, color }: { src?: string, name: string, size?: number, color?: string }) => {
  const [missing, setMissing] = useState('')
  const tint = [...name].reduce((value, ch) => (value * 31 + ch.charCodeAt(0)) % 360, 32)
  return <span aria-hidden="true" class="avatar" style={{ width: size, height: size, backgroundColor: color ?? 'hsl(' + tint + ' 40% 36%)' }}>
    {src && src !== missing ? <img alt="" loading={size >= 50 ? 'eager' : 'lazy'} referrerPolicy="no-referrer" src={src} onError={() => setMissing(src)} />
      : <span style={{ fontSize: Math.round(size * 0.47) }}>{[...name][0]?.toUpperCase()}</span>}
  </span>
}

export const Verified = () => <svg class="verified" viewBox="0 0 20 20" width="16" height="16" aria-label="Verified" role="img">
  <path fill="currentColor" d="m10 0 3 2 3.6.4 1 3.6L20 10l-2.5 3.4-.9 4-4 .6-2.6 2-3-2-3.7-.6-1-3.7L0 10l2.2-3.4 1-4 3.8-.7Z"/>
  <path fill="none" stroke="var(--panel)" stroke-width="2.5" d="m5.3 10 3.1 3.2 6.3-6.3" />
</svg>

/** What takes letters and digits for itself. A slider or a checkbox does not. */
export const TEXT_FIELDS = 'input:not([type=range],[type=checkbox],[type=radio]),textarea,select,[contenteditable=true]'

/** Hears each press on the page. Where Back asks a page (Chromium), a finger counts once it is lifted or moves up or down. Back can be a swipe from
 * the edge: the page hears of it first, on a slow phone to its end, and what it closed there would not be open any more when Back asks. */
export const onPress = (act: (event: PointerEvent) => void, signal: AbortSignal) => {
  let press: PointerEvent | undefined
  const hear = (event: PointerEvent) => {
    if (event.type === 'pointerdown') press = event
    if (press?.pointerId !== event.pointerId) return
    if (event.pointerType === 'touch' && 'CloseWatcher' in window) {
      const aside = Math.abs(event.clientX - press.clientX)
      const along = Math.abs(event.clientY - press.clientY)
      if (event.type === 'pointerup' ? aside > 20 : along <= Math.max(aside, 8)) return
    }
    act(press)
    press = undefined
  }
  for (const type of ['pointerdown', 'pointermove', 'pointerup'] as const) document.addEventListener(type, hear, { signal })
}

/** Android's Back closes what lies over the page, where the browser asks for that (Chromium), instead of leaving the page. A computer asks the same
 * for Escape, which everything that is `open` takes for itself. */
export const useBack = (open: unknown, close: () => void) => {
  const latest = useRef(close)
  latest.current = close
  useLayoutEffect(() => {
    const Watcher: (new () => { onclose: () => void, destroy: () => void }) | undefined = Reflect.get(window, 'CloseWatcher')
    if (!open || !Watcher || !matchMedia('(pointer: coarse)').matches) return
    const watcher = new Watcher()
    watcher.onclose = () => latest.current()
    return () => watcher.destroy()
  }, [open])
}

/** Escape restores the trigger. Moving outside closes the menu without moving focus back. */
export const Menu = ({ name, icon, children, align = 'right', className = '', groupName, disabled, onOpen }: {
  name: string, icon: ComponentChildren, children: ComponentChildren, align?: 'left' | 'right', className?: string,
  groupName?: string, disabled?: boolean, onOpen?: () => void,
}) => {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const top = useRef(0)
  // A pinned picture takes up the top of the viewport as well as the header on phones.
  const place = () => {
    const menu = panel.current!
    const rect = button.current!.getBoundingClientRect()
    // A turned phone can hide the button, and the menu with it.
    if (!rect.width) return setOpen(false)
    top.current = rect.top
    const header = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0
    const stage = root.current!.closest('.toolbar')?.parentElement?.querySelector('.video-wrap')
    const bottom = stage && getComputedStyle(stage).position === 'sticky' ? stage.getBoundingClientRect().bottom : header
    const above = rect.top - Math.max(header, bottom) - 10
    const dock = document.querySelector('.phone-nav')?.getBoundingClientRect().height ?? 0
    const below = innerHeight - dock - rect.bottom - 10
    const flip = below < menu.scrollHeight && above > below
    menu.toggleAttribute('data-above', flip)
    menu.style.maxHeight = Math.max(0, Math.min(520, innerHeight * .65, flip ? above : below)) + 'px'
    menu.style.removeProperty('translate')
    if (menu.closest('.rail-sort')) return
    const box = menu.getBoundingClientRect()
    const dx = Math.max(8 - box.left, Math.min(innerWidth - 8 - box.right, 0))
    if (dx) menu.style.translate = dx + 'px'
  }
  useLayoutEffect(() => {
    if (!open) return
    const dismiss = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        button.current?.focus({ preventScroll: true })
      }
    }
    const controller = new AbortController()
    const { signal } = controller
    place()
    window.addEventListener('resize', place, { signal })
    document.addEventListener('keydown', escape, { signal, capture: true })
    onPress(dismiss, signal)
    document.addEventListener('focusin', dismiss, { signal })
    return () => controller.abort()
  }, [open])
  useBack(open, () => setOpen(false))
  // A choice in the menu can change the page above its button.
  useLayoutEffect(() => {
    if (open && button.current!.getBoundingClientRect().top !== top.current) place()
  })
  return <div class={'menu-anchor ' + className} ref={root}>
    <button type="button" ref={button} class="icon-button" title={name} aria-label={name}
      aria-expanded={open} disabled={disabled} onClick={() => { if (!open) onOpen?.(); setOpen(v => !v) }}>{icon}</button>
    {open && <div ref={panel} class={'flyout ' + align} role="group" aria-label={groupName ?? name} tabIndex={-1}
      onClick={e => { if ((e.target as Element).closest('a,button:not([aria-pressed]),button[data-dismiss]')) setOpen(false) }}>
      {children}
    </div>}
  </div>
}

/** Share public routes only. If clipboard access is unavailable, leave a selected link. */
export const CopyLink = ({ href, label = 'Copy link' }: { href: string, label?: string }) => {
  const [state, setState] = useState<'ready' | 'copied' | 'select'>('ready')
  if (state === 'select') return <input aria-label="Share link" value={href} readOnly
    ref={node => { node?.focus(); node?.select() }} onFocus={event => event.currentTarget.select()} />
  return <button type="button" onClick={async e => {
    e.stopPropagation()
    try { await navigator.clipboard.writeText(href); setState('copied') } catch { setState('select') }
  }}>{state === 'copied' ? <Check size={17} /> : <Link2 size={17} />}{state === 'copied' ? 'Copied!' : label}</button>
}
