import { CircleDashed, X } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Session } from './auth'
import { bounded, frameTask, refusal } from './auth'
import { openStories, type StoryHint } from './stories'
import { Avatar } from './ui'
import './story-viewer.css'

export const StoryButton = ({ hint, expanded, open }: {
  hint?: StoryHint, expanded: boolean, open: () => void,
}) => {
  const [y, setY] = useState<number>()
  const describe = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    setY(rect.top + rect.height / 2)
  }
  const status = hint?.unread == null ? '' : hint.unread ? 'New stories' : 'No new stories. Check back later.'
  return <>
    <button type="button" class="rail-stories" aria-label="Open stories" aria-haspopup="dialog"
      data-hint={!!hint || undefined} aria-describedby={y != null ? 'story-hint' : undefined} data-unread={hint?.unread || undefined}
      onPointerEnter={e => { if (e.pointerType === 'mouse') describe(e.currentTarget) }}
      onPointerLeave={() => setY(undefined)} onFocus={e => describe(e.currentTarget)} onBlur={() => setY(undefined)}
      onKeyDown={e => { if (e.key === 'Escape') setY(undefined) }} onClick={event => {
        // WebKit does not focus a button on a pointer click. Save a reliable return target.
        event.currentTarget.focus({ preventScroll: true })
        setY(undefined)
        open()
      }}>
      <span class="story-ring">{hint?.image ? <Avatar size={26} name="Stories" src={hint.image} /> : <CircleDashed size={20} />}</span>
      {expanded && <strong>Open stories</strong>}
    </button>
    {y != null && <div class="story-hint" role="tooltip" id="story-hint" style={{ top: y + 'px' }}>
      <strong>Open stories</strong>{status && <p>{status}</p>}
    </div>}
  </>
}

const messages = {
  empty: 'No stories right now.', guest: 'Sign in to see stories.', unavailable: 'Stories unavailable.',
}

/** Reveal only the story viewer. No channel player or account page is offered as an alternative. */
export const StoryViewer = ({ session, close }: { session: Session, close: () => void }) => {
  const host = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<'loading' | 'open' | 'denied' | keyof typeof messages>('loading')
  const end = useRef(close)
  end.current = close

  useLayoutEffect(() => {
    const panel = dialog.current!
    const trigger = document.activeElement?.matches('.rail-stories, .story-shelf button')
      ? document.activeElement : document.querySelector('.profile-menu > button')
    const root = document.querySelectorAll<HTMLElement>('#app > .topbar, #app > .layout, #app > .phone-nav')
    const hide = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); end.current() }
    }
    // Keep the extension's permission sheet reachable while the viewer loads.
    panel.show()
    root.forEach(node => { node.inert = true })
    document.addEventListener('keydown', hide)
    return () => {
      document.removeEventListener('keydown', hide)
      root.forEach(node => { node.inert = false })
      panel.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  useLayoutEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, session.signal])
    const iframe = document.createElement('iframe')
    iframe.title = 'Stories viewer'
    iframe.referrerPolicy = 'no-referrer'
    iframe.inert = true
    const main = document.querySelector<HTMLVideoElement>('.player .main-video')
    let resumeAudio = false
    setState('loading')
    host.current!.append(iframe)
    const cleanup = () => {
      controller.abort()
      iframe.remove()
      if (resumeAudio && main?.isConnected) main.muted = false
      resumeAudio = false
    }
    const fail = (reason: 'denied' | keyof typeof messages) => {
      if (signal.aborted) return
      cleanup()
      setState(reason)
    }
    const opened = Promise.withResolvers<void>()
    void bounded(signal, 60_000, () => opened.promise).catch(() => fail('unavailable'))
    const ready = () => {
      if (signal.aborted) return
      opened.resolve()
      if (main?.isConnected && !main.muted) {
        main.muted = true
        resumeAudio = true
      }
      iframe.inert = false
      setState('open')
      iframe.focus({ preventScroll: true })
    }
    const close = () => { if (!signal.aborted) end.current() }
    const suspend = () => {
      iframe.inert = true
      setState('loading')
    }
    void frameTask(signal, () => openStories(session, iframe, signal, ready, close, suspend))
      .then(result => result === 'closed' ? close() : fail(result),
        error => fail(error?.name === 'PermissionDeniedError' ? 'denied' : 'unavailable'))
    return cleanup
  }, [session, attempt])

  return <dialog ref={dialog} class="story-viewer" aria-label="Stories" aria-modal="true">
    <div class="story-title">
      <strong>Stories</strong>
      <button type="button" class="icon-button" aria-label="Close stories" onClick={close}><X size={24} /></button>
    </div>
    <div class="story-document" ref={host} data-ready={state === 'open' || undefined} />
    {state !== 'open' && <div class="story-state">
      {state === 'loading' ? <span role="status">Opening stories…</span> : <>
        <p role="status">{state === 'denied' ? refusal('Permission declined.') : messages[state]}</p>
        <button type="button" onClick={() => setAttempt(n => n + 1)}>Retry</button>
      </>}
    </div>}
  </dialog>
}
