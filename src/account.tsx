import type { Backend, Session } from './auth'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { RefreshCw, X } from 'lucide-preact'
import { connect, directoryFrame, accountClient, nativeFrames, signInAccess, refusal } from './auth'

const flag = 'tally.reconnect'
// This preference is only a request to recheck Twitch. No account data crosses tabs.
const backend = (value: string | null): Backend | undefined =>
  value === '1' ? 'native' : value === 'cloud' ? 'cloud' : undefined
const shared = () => {
  try { return backend(localStorage.getItem(flag)) } catch { return undefined }
}
const refusedBefore = () => {
  try { return localStorage.getItem(flag) === 'declined' } catch { return false }
}
const returning = () => {
  try { return shared() ?? backend(sessionStorage.getItem(flag)) } catch { return undefined }
}
const rememberTab = (value?: string) => {
  try {
    if (value) sessionStorage.setItem(flag, value)
    else sessionStorage.removeItem(flag)
  } catch {
    // Browser storage is optional, including inside the FKN shell.
  }
}
// Declined keeps the next start from asking again. It is no log out, so windows that are connected stay connected.
const remember = (source?: Backend | 'declined') => {
  const value = source === 'native' ? '1' : source
  try {
    if (value) localStorage.setItem(flag, value)
    else localStorage.removeItem(flag)
    rememberTab()
  } catch { rememberTab(value) }
}

const warm = () => { void import('./platform').catch(() => {}) }
const intent = { onPointerEnter: warm, onFocus: warm, onPointerDown: warm }

type Verification = 'idle' | 'checking' | 'guest' | 'failed'

// Twitch can finish in a different tab without changing the form. Recheck on return.
// A tab opened in the background may never take focus, so also check at widening intervals.
const watchSignIn = (signal: AbortSignal, automatic: boolean, check: () => Promise<Session | undefined>,
  connected: (account: Session) => void, report: (state: Verification) => void, denied: (error: unknown) => boolean) => {
  let timer: number | undefined
  let interval = 8000
  let checking = false
  let requested = false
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

/** One connection for the header and chat. Log Out signs Tally out of Twitch first. Expiry and other tabs only clear Tally's state. */
export const useAccount = (clearLists: () => void) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  const recheck = useRef<(() => void) | undefined>(undefined)
  const reopen = useRef(false)
  // After a no this window asks again only when the viewer signs in here. Another window's sign-in is no reason.
  const refused = useRef(refusedBefore())
  const [verification, setVerification] = useState<Verification>('idle')
  const [cloudForm, setCloudForm] = useState<false | 'browser' | 'desktop'>(false)
  const [session, setSession] = useState<Session>()
  const [busy, setBusy] = useState(() => !!returning())
  const [restoring, setRestoring] = useState(busy)
  const [register, setRegister] = useState(false)
  const [error, setError] = useState('')
  const [leaving, setLeaving] = useState(false)
  const [stillSignedIn, setStillSignedIn] = useState(false)

  const disconnect = () => {
    session?.disconnect()
    remember()
    clearLists()
    setSession(undefined)
    setStillSignedIn(false)
  }

  const logOut = async () => {
    if (!session || leaving) return
    setLeaving(true)
    setStillSignedIn(false)
    const frame = directoryFrame('Twitch sign-out')
    try {
      if (await session.signOut(frame)) disconnect()
      else setStillSignedIn(true)
    } catch {
      // Another tab or an expired session may have disconnected already.
      if (!session.signal.aborted) setStillSignedIn(true)
    } finally {
      frame.remove()
      setLeaving(false)
    }
  }

  const finish = () => {
    pending.current?.abort()
    pending.current = undefined
    recheck.current = undefined
    host.current?.replaceChildren()
    dialog.current?.close()
    setVerification('idle')
    setCloudForm(false)
    setRestoring(false)
    setBusy(false)
  }

  const accept = (account: Session) => {
    remember(account.backend)
    setSession(account)
    finish()
  }

  const start = async (reconnect = false, signup = false) => {
    if (pending.current || (session && !session.signal.aborted && !reconnect)) return
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    const sharedCheck = reconnect ? shared() : undefined
    if (!reconnect) refused.current = false
    setError('')
    setCloudForm(false)
    setBusy(true)
    setRestoring(reconnect)
    setRegister(signup)
    try {
      const client = await accountClient(reconnect ? returning() : undefined, signal)
      if (!client) return
      // Another window's question can keep this one waiting for long. Show what a guest sees meanwhile.
      const waiting = setTimeout(() => setRestoring(false), 5000)
      const allowed = await signInAccess(client, signal, reconnect).finally(() => clearTimeout(waiting))
      signal.throwIfAborted()
      if (!allowed) {
        refused.current = true
        if (returning() === client.backend) remember('declined')
        if (!reconnect) setError(refusal())
        return
      }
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
      // A cloud lookup boots a second copy of Twitch. The visible form already
      // reports completion, so only restore and manual checks need the directory.
      const native = client.backend === 'native'
      let connected = native || reconnect ? await check() : undefined
      signal.throwIfAborted()
      // A tab can disconnect while this one is waiting for the extension. A no given in another window is none.
      if (sharedCheck && shared() !== sharedCheck && !refusedBefore()) return
      if (!connected && reconnect) return remember()
      if (!connected) {
        if (!native) {
          const promote = () => {
            if (signal.aborted || pending.current !== controller || !nativeFrames(client)) return
            finish()
            void start(false, signup)
          }
          client.extensionEvents.addEventListener('statuschange', promote)
          signal.addEventListener('abort', () => client.extensionEvents.removeEventListener('statuschange', promote), { once: true })
          setCloudForm(client.isExtensionExposed() ? 'desktop' : 'browser')
        }
        const frame = document.createElement('iframe')
        frame.title = 'Twitch sign-in'
        frame.referrerPolicy = 'no-referrer'
        host.current!.append(frame)
        dialog.current!.showModal()
        recheck.current = watchSignIn(signal, native, check, accept, setVerification, client.isPermissionDenied)
        connected = await connect(client, frame, signal, false, signup)
      }
      if (!connected || signal.aborted) return
      accept(connected)
    } catch {
      if (!signal.aborted && !reconnect) setError('Couldn’t open Twitch.')
    } finally {
      if (pending.current === controller) finish()
    }
  }

  useLayoutEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== flag && event.key !== null) return
      // Same-origin frames also emit events for their tab-only storage.
      try { if (event.storageArea !== localStorage) return } catch { return }
      if (event.newValue === 'declined') {
        // The no was given in another window. A window that is connected stays it after a reload, too.
        if (session) rememberTab(session.backend === 'native' ? '1' : 'cloud')
        return
      }
      const next = shared()
      if (next) {
        if (session?.backend === next) return
        if (session) {
          session.disconnect()
          clearLists()
          setSession(undefined)
        }
        if (!pending.current && !refused.current) void start(true)
      } else if (session || pending.current) {
        finish()
        disconnect()
      }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [session])

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !pending.current) return
      // Else the browser goes on to close the panel below the form.
      event.preventDefault()
      finish()
    }
    window.addEventListener('keydown', close)
    window.addEventListener('pagehide', finish)
    if (busy) {
      void start(true)
      rememberTab()
    }
    return () => {
      window.removeEventListener('keydown', close)
      window.removeEventListener('pagehide', finish)
      pending.current?.abort()
    }
  }, [])

  const signIn = () => start()
  const reSignIn = () => {
    reopen.current = true
    disconnect()
  }
  useEffect(() => {
    if (!session && reopen.current) {
      reopen.current = false
      void start()
    }
  }, [session])
  const controls = !session && <>
    <button type="button" class="login" aria-label={busy ? 'Cancel' : 'Sign in'} {...intent}
      onClick={busy ? finish : signIn}>{restoring ? <span class="shimmer loading-avatar" aria-hidden="true" /> :
        busy ? 'Cancel' : 'Log In'}</button>
    {!busy && <button type="button" class="primary signup" {...intent} onClick={() => void start(false, true)}>Sign Up</button>}
  </>
  const prompt = <>{!session && <>
    <dialog ref={dialog} class="twitch-auth" aria-label={register ? 'Sign up for Twitch' : 'Sign in to Twitch'} onCancel={finish}>
      <div class="twitch-title">
        <strong>{register ? 'Sign up for Twitch' : 'Sign in to Twitch'}</strong>
        <button type="button" class="check-login" onClick={() => recheck.current?.()} disabled={verification === 'checking'}
          aria-label="Check sign-in" title="Check whether sign-in has completed">
          <RefreshCw size={15} />{verification === 'checking' ? 'Checking…' : 'Check sign-in'}
        </button>
        <button type="button" aria-label="Close sign-in" onClick={finish}><X size={18} /></button>
      </div>
      {cloudForm && <p class="auth-mode">Using FKN cloud.{cloudForm === 'browser' &&
        ' If the FKN extension is enabled, allow it on all sites or click it to use your browser’s Twitch session.'}</p>}
      {verification === 'guest' && <p role="status">You’re still signed out. {
        // The installed app runs in a frame that cannot open a tab.
        cloudForm || window.top !== window
        ? 'Finish signing in, then check again.'
        : <a href="https://www.twitch.tv/login" target="_blank" rel="noopener noreferrer">Log in on Twitch</a>}</p>}
      {verification === 'failed' && <p role="status">Couldn’t check sign-in.</p>}
      <div class="twitch-host" ref={host} />
    </dialog>
    {error && <div class="signin-error" role="alert">
      {error} <button onClick={() => void start(false, register)}>Try again</button>
      <button type="button" aria-label="Dismiss" onClick={() => setError('')}><X size={16} /></button>
    </div>}
  </>}
    {stillSignedIn && <div class="signin-error" role="alert">
      Couldn’t log out of Twitch. <button onClick={() => void logOut()}>Try again</button>
      <button onClick={disconnect}>Disconnect</button>
      <button type="button" aria-label="Dismiss" onClick={() => setStillSignedIn(false)}><X size={16} /></button>
    </div>}
  </>
  return { session, controls, restoring, prompt, disconnect, reSignIn, logOut, leaving, chatSignIn: { ...intent, disabled: busy, onClick: signIn } }
}
