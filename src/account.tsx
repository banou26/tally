import type { Session } from './auth'
import { useEffect, useRef, useState } from 'preact/hooks'
import { LogOut, X } from 'lucide-preact'
import { connect, directoryFrame, nativeClient } from './auth'

const flag = 'tally.reconnect'
const remember = (enabled: boolean) => {
  try {
    if (enabled) sessionStorage.setItem(flag, '1')
    else sessionStorage.removeItem(flag)
  } catch {
    // Browser storage is optional, including inside the FKN shell.
  }
}

const warm = () => { void import('./platform').catch(() => {}) }
const intent = { onPointerEnter: warm, onFocus: warm, onPointerDown: warm }

/** One connection for the header and chat. Disconnect clears Tally's state and leaves Twitch signed in. */
export const useAccount = (clearLists: () => void) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  const [session, setSession] = useState<Session>()
  const [busy, setBusy] = useState(false)
  const [register, setRegister] = useState(false)
  const [error, setError] = useState(false)

  const disconnect = () => {
    session?.disconnect()
    remember(false)
    clearLists()
    setSession(undefined)
  }

  const finish = () => {
    pending.current = undefined
    host.current?.replaceChildren()
    dialog.current?.close()
    setBusy(false)
  }

  const cancel = () => {
    pending.current?.abort()
    finish()
  }

  const start = async (reconnect = false, signup = false) => {
    if (pending.current || session) return
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setError(false)
    setBusy(true)
    setRegister(signup)
    try {
      const client = await nativeClient(!reconnect, signal)
      if (!client) return
      signal.throwIfAborted()
      const check = directoryFrame('Check Twitch session')
      const remove = () => check.remove()
      signal.addEventListener('abort', remove, { once: true })
      let connected = await connect(client, check, signal, true).finally(() => {
        signal.removeEventListener('abort', remove)
        remove()
      })
      signal.throwIfAborted()
      if (!connected && !reconnect) {
        const frame = document.createElement('iframe')
        frame.title = 'Twitch sign-in'
        frame.referrerPolicy = 'no-referrer'
        host.current!.append(frame)
        dialog.current!.showModal()
        connected = await connect(client, frame, signal, false, signup)
      }
      if (!connected || signal.aborted) return
      remember(true)
      setSession(connected)
    } catch {
      if (!signal.aborted && !reconnect) setError(true)
    } finally {
      if (pending.current === controller) finish()
    }
  }

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && pending.current) cancel()
    }
    window.addEventListener('keydown', close)
    window.addEventListener('pagehide', cancel)
    try {
      if (sessionStorage.getItem(flag) === '1') {
        remember(false)
        void start(true)
      }
    } catch {
      // Keep guest playback available in browsers that disable tab storage.
    }
    return () => {
      window.removeEventListener('keydown', close)
      window.removeEventListener('pagehide', cancel)
      pending.current?.abort()
    }
  }, [])

  const signIn = () => start()
  const controls = session ? <button type="button" class="icon-button" title="Disconnect Twitch from Tally" aria-label="Disconnect"
    onClick={disconnect}><LogOut size={19} /></button> : <>
    <button type="button" class="login" aria-label={busy ? 'Cancel' : 'Sign in'} {...intent}
      onClick={busy ? cancel : signIn}>{busy ? 'Cancel' : 'Log In'}</button>
    {!busy && <button type="button" class="primary signup" {...intent} onClick={() => void start(false, true)}>Sign Up</button>}
  </>
  const prompt = !session && <>
    <dialog ref={dialog} class="twitch-auth" aria-label={register ? 'Sign up for Twitch' : 'Sign in to Twitch'} onCancel={cancel}>
      <div class="twitch-title">
        <strong>{register ? 'Sign up for Twitch' : 'Sign in to Twitch'}</strong>
        <button type="button" aria-label="Close sign-in" onClick={cancel}><X size={18} /></button>
      </div>
      <div class="twitch-host" ref={host} />
    </dialog>
    {error && <div class="signin-error" role="alert">
      Couldn’t open Twitch. <button onClick={() => void start(false, register)}>Try again</button>
      <button type="button" aria-label="Dismiss" onClick={() => setError(false)}><X size={16} /></button>
    </div>}
  </>
  return { session, controls, prompt, disconnect, chatSignIn: { ...intent, disabled: busy, onClick: signIn } }
}
