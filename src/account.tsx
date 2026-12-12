import type { ClipScope, Session } from './auth'

import { useEffect, useRef, useState } from 'preact/hooks'

import { revoke, signIn, validate } from './auth'

type Props = {
  session: Session | undefined
  onChange: (session?: Session) => void
}

const configuredId = import.meta.env.VITE_TWITCH_CLIENT_ID?.trim()

/** Owns the cancellable sign-in prompt and checks that Twitch still authorizes the active session. */
export const Account = ({ session, onChange }: Props) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [activation, setActivation] = useState<{ code: string, url: string }>()
  const [error, setError] = useState('')

  useEffect(() => () => pending.current?.abort(), [])

  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    const timer = setInterval(async () => {
      try {
        const next = await validate(session, controller.signal)
        if (controller.signal.aborted) return
        if (next.userId !== session.userId || session.scopes.some(scope => !next.scopes.includes(scope))) onChange()
        else if (next.login !== session.login) onChange(next)
      } catch (reason) {
        if (!controller.signal.aborted && (reason as { status?: number })?.status === 401) onChange()
      }
    }, 3_600_000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [session, onChange])

  if (session) return (
    <button type="button" onClick={() => {
      onChange()
      void revoke(session).catch(() => {})
    }}>Sign out</button>
  )

  const cancel = () => {
    pending.current?.abort()
    pending.current = undefined
    setActivation(undefined)
    setError('')
    setBusy(false)
    dialog.current?.close()
  }

  const start = async (form: HTMLFormElement) => {
    if (pending.current) return
    const data = new FormData(form)
    const clientId = configuredId || String(data.get('clientId') ?? '').trim()
    const scope = data.get('clips') as ClipScope | ''
    const controller = new AbortController()
    pending.current = controller
    setError('')
    setBusy(true)
    try {
      const next = await signIn(clientId, setActivation, controller.signal, scope || undefined)
      if (controller.signal.aborted) return
      cancel()
      onChange(next)
    } catch {
      if (controller.signal.aborted) return
      pending.current = undefined
      setActivation(undefined)
      setBusy(false)
      setError('Could not sign in. Try again.')
    }
  }

  return (
    <>
      <button type="button" class="primary" onClick={() => dialog.current?.showModal()}>Sign in</button>
      <dialog ref={dialog} aria-labelledby="twitch-sign-in" onCancel={cancel}>
        <form onSubmit={event => {
          event.preventDefault()
          void start(event.currentTarget)
        }}>
          <h2 id="twitch-sign-in">Sign in to Twitch</h2>
          {activation ? (
            <>
              {window === window.top
                ? <a href={activation.url} target="_blank" rel="noopener noreferrer">twitch.tv/activate</a>
                : <p>Enter this code at twitch.tv/activate</p>}
              <output>{activation.code}</output>
            </>
          ) : (
            <>
              {!configuredId && (
                <label>Twitch client ID
                  <input name="clientId" required autoComplete="off" spellcheck={false} />
                </label>
              )}
              <label>Clip downloads
                <select name="clips">
                  <option value="">Off</option>
                  <option value="channel:manage:clips">My channel</option>
                  <option value="editor:manage:clips">Channels I edit</option>
                </select>
              </label>
              {error && <p role="alert">{error}</p>}
              <button type="submit" disabled={busy}>Continue</button>
            </>
          )}
          <button type="button" onClick={cancel}>Cancel</button>
        </form>
      </dialog>
    </>
  )
}

export default Account
