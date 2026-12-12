/** A Twitch login held only for the lifetime of this page. */
export type Session = {
  clientId: string
  token: string
  userId: string
  login: string
  scopes: string[]
}

/** Request one of these only when the viewer chooses to manage clips. */
export type ClipScope = 'channel:manage:clips' | 'editor:manage:clips'

const scopes = ['chat:read', 'chat:edit', 'user:read:follows']
const oauth = 'https://id.twitch.tv/oauth2/'
const failure = (status: number) => Object.assign(new Error('Twitch sign-in failed.'), { status })

const request = (path: string, init: RequestInit, signal?: AbortSignal) => {
  const timeout = AbortSignal.timeout(15_000)
  return fetch(oauth + path, {
    ...init,
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
}

const post = (path: string, fields: Record<string, string>, signal?: AbortSignal) =>
  request(path, { method: 'POST', body: new URLSearchParams(fields) }, signal)

/** Validate a new token or recheck the current session hourly. A 401 ends the session. */
export const validate = async ({ clientId, token }: Pick<Session, 'clientId' | 'token'>, signal?: AbortSignal): Promise<Session> => {
  const response = await request('validate', { headers: { Authorization: `Bearer ${token}` } }, signal)
  if (!response.ok) throw failure(response.status)
  const data = await response.json()
  if (data?.client_id !== clientId || typeof data.user_id !== 'string' || !data.user_id ||
    typeof data.login !== 'string' || !data.login || !Array.isArray(data.scopes) ||
    !data.scopes.every((scope: unknown) => typeof scope === 'string')) throw failure(401)
  return { clientId, token, userId: data.user_id, login: data.login, scopes: data.scopes }
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted()
  const cancel = () => {
    clearTimeout(timer)
    reject(signal.reason)
  }
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', cancel)
    resolve()
  }, ms)
  signal.addEventListener('abort', cancel, { once: true })
})

/** Show the user code in the app and wait for approval on Twitch, including in frames without popup access. */
export const signIn = async (
  clientId: string,
  show: (activation: { code: string, url: string }) => void,
  signal: AbortSignal,
  clipScope?: ClipScope,
): Promise<Session> => {
  signal.throwIfAborted()
  if (!clientId.trim()) throw new Error('Twitch client ID required.')
  const requested = clipScope ? [...scopes, clipScope] : scopes
  const fields = { client_id: clientId, scopes: requested.join(' ') }
  const response = await post('device', fields, signal)
  if (!response.ok) throw failure(response.status)
  const grant = await response.json()
  if (typeof grant?.device_code !== 'string' || !grant.device_code ||
    typeof grant.user_code !== 'string' || !grant.user_code ||
    !Number.isSafeInteger(grant.expires_in) || grant.expires_in <= 0 ||
    !Number.isSafeInteger(grant.interval) || grant.interval <= 0) throw failure(502)
  const url = new URL(grant.verification_uri)
  if (url.origin !== 'https://www.twitch.tv' || url.pathname !== '/activate' || url.username || url.password) throw failure(502)
  signal.throwIfAborted()
  show({ code: grant.user_code, url: url.href })

  const expires = Date.now() + grant.expires_in * 1_000
  let interval = grant.interval * 1_000
  while (Date.now() < expires) {
    await wait(Math.min(interval, expires - Date.now()), signal)
    if (Date.now() >= expires) break
    const poll = await post('token', {
      ...fields,
      device_code: grant.device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }, signal)
    const result = await poll.json()
    if (poll.ok) {
      if (typeof result?.access_token !== 'string' || !result.access_token) throw failure(502)
      const session = await validate({ clientId, token: result.access_token }, signal)
      signal.throwIfAborted()
      if (!requested.every(scope => session.scopes.includes(scope))) throw failure(403)
      return session
    }
    const reason = result?.error ?? result?.message
    if (poll.status !== 400) throw failure(poll.status)
    if (reason === 'slow_down') interval += 5_000
    else if (reason !== 'authorization_pending') throw failure(poll.status)
  }
  throw new Error('Twitch code expired. Sign in again.')
}

/** Revoke this page's token. Callers should drop local state even if Twitch is unreachable. */
export const revoke = async ({ clientId, token }: Session, signal?: AbortSignal) => {
  const response = await post('revoke', { client_id: clientId, token }, signal)
  if (!response.ok) throw failure(response.status)
}
