import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { X } from 'lucide-preact'
import type { ChatSelection } from './commands'

/** On stacked layouts, bring the chat column clear of the sticky picture without moving a desktop viewer. */
export const revealChat = (node: HTMLElement) => {
  const chat = node.closest('.chat-surface')
  if (chat && getComputedStyle(chat.parentElement!).position === 'static') chat.scrollIntoView({ block: 'nearest' })
}

type Panel = { kind: ChatSelection['kind'] | 'settings' | 'tools' | 'away' | 'send', trigger: HTMLElement }

const titles: Record<Panel['kind'], string> = {
  tools: 'Room tools', away: 'While you were away', send: 'Send to live chat?',
  settings: 'Chat settings', people: 'People in chat', chatters: 'Recent chatters', viewer: 'Viewer card', identity: 'Chat identity',
  rules: 'Chat rules', delete: 'Delete message', help: 'Chat commands', rewards: 'Channel Points',
  moderation: 'Moderation', cheer: 'Cheer', moderators: 'Moderators', vips: 'VIPs',
}

/** Chat tools share positioning, dismissal and focus return in live and replay chat. */
export const ChatPanel = ({ panel, dismiss, children }: { panel: Panel, dismiss: () => void, children: ComponentChildren }) => {
  const box = useRef<HTMLDivElement>(null)
  const title = titles[panel.kind]
  const close = () => {
    dismiss()
    panel.trigger.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    const root = box.current!
    const chat = root.parentElement!.getBoundingClientRect()
    const origin = (panel.trigger.closest('.messages > div') ?? panel.trigger).getBoundingClientRect()
    const nearTop = origin.top + origin.height / 2 < chat.top + chat.height / 2
    // Leave adjacent messages selectable and keep Delete away from the pointer that opened it.
    const top = panel.kind === 'delete' ? !nearTop : nearTop
    root.dataset.edge = top ? 'top' : 'bottom'
    if (panel.kind !== 'delete') {
      root.style.setProperty('--trigger-offset', (top ? origin.bottom - chat.top : chat.bottom - origin.top) + 'px')
    }
    revealChat(root)
    const outside = (event: Event) => {
      const target = event.target as Node
      // A toolbar button toggles its panel. Returning to the draft abandons an open command review.
      if (root.contains(target) || (panel.trigger instanceof HTMLButtonElement && panel.trigger.contains(target))) return
      dismiss()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    // Losing a role can remove the focused confirmation button while its panel is still open.
    document.addEventListener('keydown', escape)
    const focus = root.querySelector<HTMLInputElement>('input[type=search]') ??
      root.querySelector<HTMLButtonElement>('.chat-panel-head button') ?? root
    focus.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [panel])
  return <div class="chat-panel" ref={box} role="dialog" tabIndex={-1} aria-label={title}>
    <div class="chat-panel-head">
      <strong>{title}</strong>
      <button class="chat-icon" aria-label="Close" title="Close" onClick={close}><X size={18} /></button>
    </div>
    {panel.kind === 'settings' ? <div class="chat-preferences">
      {children}
      <button type="button" class="chat-done" onClick={close}>Done</button>
    </div> : children}
  </div>
}
