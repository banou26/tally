import { ChevronDown, Info } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { onPress, useBack } from '../ui'
import type { ChatModes } from './irc'

/** Build short labels for the composer and complete restrictions for the details and accessible description. */
export const activeModes = ({ followers, slow, subscribers, emotes, unique }: ChatModes) => {
  const items: { label: string, limit?: string, detail: string }[] = []
  if (followers != null && followers >= 0) {
    const limit = !followers ? undefined :
      followers % 1440 === 0 ? followers / 1440 + (followers === 1440 ? ' day' : ' days')
        : followers % 60 === 0 ? followers / 60 + ' hr' : followers + ' min'
    items.push({ label: 'Followers only', limit, detail: 'Followers-only chat' + (limit ? ' · ' + limit + ' minimum' : '') })
  }
  if (subscribers) items.push({ label: 'Subscribers only', detail: 'Subscribers-only chat' })
  if (emotes) items.push({ label: 'Emotes only', detail: 'Emote-only chat' })
  if (slow) items.push({ label: 'Slow mode', limit: slow + 's', detail: 'Slow mode (' + slow + 's)' })
  if (unique) items.push({ label: 'Unique chat', detail: 'Unique chat' })
  return items
}

/** Show a compact summary without shifting the draft when room restrictions change. */
export const ModeIndicator = ({ items, id }: { items: ReturnType<typeof activeModes>, id: string }) => {
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const dismiss = () => { setOpen(false); setPreview(false) }
  useLayoutEffect(() => {
    if (!open) return
    const close = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) dismiss()
    }
    const controller = new AbortController()
    onPress(close, controller.signal)
    document.addEventListener('focusin', close, { signal: controller.signal })
    return () => controller.abort()
  }, [open])
  useBack(open, dismiss)
  return <div class="mode-indicator" ref={root}>
    <span class="announce" role="status" aria-label="Chat modes" aria-atomic="true">
      <span id={id}>{items.map(item => item.detail).join(' · ')}</span>
    </span>
    <button type="button" class="chat-modes" aria-label="Chat modes" aria-expanded={open} aria-describedby={id}
      aria-controls={open ? id + '-details' : undefined}
      onPointerEnter={event => { if (event.pointerType === 'mouse') setPreview(true) }}
      onPointerLeave={() => setPreview(false)} onFocus={event => {
        if (event.currentTarget.matches(':focus-visible')) setPreview(true)
      }} onBlur={() => setPreview(false)}
      onClick={() => { setPreview(false); setOpen(!open) }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || (!open && !preview)) return
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }}>
      <Info size={14} aria-hidden="true" />{items[0]?.label}
      {items.length > 1 && <span>+{items.length - 1}</span>}<ChevronDown size={14} aria-hidden="true" />
    </button>
    {open ? <section class="mode-details" aria-label="Chat mode details" id={id + '-details'}>
      {items.map(item => <div key={item.label}>{item.detail}</div>)}
    </section> : preview && <div class="mode-details" role="tooltip">
      {items.map(item => item.limit ? item.label + ' · ' + item.limit : item.label).join(' · ')}
    </div>}
  </div>
}
