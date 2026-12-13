import type { Session } from './auth'
import { useEffect, useRef, useState } from 'preact/hooks'
import { RefreshCw, X } from 'lucide-preact'
import { connect, directoryFrame, nativeClient } from './auth'

const flag = 'tally.reconnect'
const returning = () => {
  try { return sessionStorage.getItem(flag) === '1' } catch { return false }
}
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

type Verification = 'idle' | 'checking' | 'guest' | 'failed'

// Twitch can finish in a different tab without changing the form. Recheck on return.
// A tab opened in the background may never take focus, so also check at widening intervals.
const watchSignIn = (signal: AbortSignal, check: () => Promise<Session | undefined>,
  connected: (account: Session) => void, report: (state: Verification) => void, denied: (error: unknown) => boolean) => {
  let timer: number | undefined
  let interval = 8000
  let checking = false
  let requested = false
  let automatic = true
  let returnedDuringCheck = false
  const schedule = (ms: number) => {
    clearTimeout(timer)
    if (signal.aborted || !automatic || document.hidden || checking) return
    timer = window.setTimeout(() => void verify(false), ms)
  }
  const verify = async (manual: boolean) => {
    if (signal.aborted || (!manual && document.hidden)) return
    if (manual) {
      requested = true
      report('checking')
    }
    if (checking) return
    clearTimeout(timer)
    checking = true
    try {
      const account = await check()
      if (signal.aborted) return
      if (account) return connected(account)
      if (requested) report('guest')
    } catch (error) {
      if (signal.aborted) return
      if (denied(error)) automatic = false
      if (requested) report('failed')
    } finally {
      if (!requested) interval = Math.min(interval * 2, 60_000)
      checking = false
      requested = false
      schedule(returnedDuringCheck ? 250 : interval)
      returnedDuringCheck = false
    }
  }
  const returned = () => {
    // A read started before the new tab finished can still report a guest.
    if (checking) returnedDuringCheck = !document.hidden
    else schedule(250)
  }
  window.addEventListener('focus', returned, { signal })
  document.addEventListener('visibilitychange', returned, { signal })
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  schedule(interval)
  return () => void verify(true)
}

/** One connection for the header and chat. Disconnect clears Tally's state and leaves Twitch signed in. */
export const useAccount = (clearLists: () => void) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  const recheck = useRef<(() => void) | undefined>(undefined)
  const [verification, setVerification] = useState<Verification>('idle')
  const [session, setSession] = useState<Session>()
  const [busy, setBusy] = useState(returning)
  const [register, setRegister] = useState(false)
  const [error, setError] = useState(false)

  const disconnect = () => {
    session?.disconnect()
    remember(false)
    clearLists()
    setSession(undefined)
  }

  const finish = () => {
    pending.current?.abort()
    pending.current = undefined
    recheck.current = undefined
    host.current?.replaceChildren()
    dialog.current?.close()
    setVerification('idle')
    setBusy(false)
  }

  const accept = (account: Session) => {
    remember(true)
    setSession(account)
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
      const check = async () => {
        signal.throwIfAborted()
        const frame = directoryFrame('Check Twitch session')
        const remove = () => frame.remove()
        signal.addEventListener('abort', remove, { once: true })
        try { return await connect(client, frame, signal, true) } finally {
          signal.removeEventListener('abort', remove)
          remove()
        }
      }
      let connected = await check()
      signal.throwIfAborted()
      if (!connected && !reconnect) {
        const frame = document.createElement('iframe')
        frame.title = 'Twitch sign-in'
        frame.referrerPolicy = 'no-referrer'
        host.current!.append(frame)
        dialog.current!.showModal()
        recheck.current = watchSignIn(signal, check, accept, setVerification, client.isPermissionDenied)
        connected = await connect(client, frame, signal, false, signup)
      }
      if (!connected || signal.aborted) return
      accept(connected)
    } catch {
      if (!signal.aborted && !reconnect) setError(true)
    } finally {
      if (pending.current === controller) finish()
    }
  }

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && pending.current) finish()
    }
    window.addEventListener('keydown', close)
    window.addEventListener('pagehide', finish)
    if (busy) {
      remember(false)
      void start(true)
    }
    return () => {
      window.removeEventListener('keydown', close)
      window.removeEventListener('pagehide', finish)
      pending.current?.abort()
    }
  }, [])

  const signIn = () => start()
  const controls = !session && <>
    <button type="button" class="login" aria-label={busy ? 'Cancel' : 'Sign in'} {...intent}
      onClick={busy ? finish : signIn}>{busy ? 'Cancel' : 'Log In'}</button>
    {!busy && <button type="button" class="primary signup" {...intent} onClick={() => void start(false, true)}>Sign Up</button>}
  </>
  const prompt = !session && <>
    <dialog ref={dialog} class="twitch-auth" aria-label={register ? 'Sign up for Twitch' : 'Sign in to Twitch'} onCancel={finish}>
      <div class="twitch-title">
        <strong>{register ? 'Sign up for Twitch' : 'Sign in to Twitch'}</strong>
        <button type="button" class="check-login" onClick={() => recheck.current?.()} disabled={verification === 'checking'}
          aria-label="Check sign-in" title="Check whether sign-in has completed">
          <RefreshCw size={15} />{verification === 'checking' ? 'Checking…' : 'Check sign-in'}
        </button>
        <button type="button" aria-label="Close sign-in" onClick={finish}><X size={18} /></button>
      </div>
      {verification === 'guest' && <p role="status">You’re still signed out. Finish signing in, then check again.</p>}
      {verification === 'failed' && <p role="status">Couldn’t check sign-in.</p>}
      <div class="twitch-host" ref={host} />
    </dialog>
    {error && <div class="signin-error" role="alert">
      Couldn’t open Twitch. <button onClick={() => void start(false, register)}>Try again</button>
      <button type="button" aria-label="Dismiss" onClick={() => setError(false)}><X size={16} /></button>
    </div>}
  </>
  return { session, controls, prompt, disconnect, chatSignIn: { ...intent, disabled: busy, onClick: signIn } }
}
