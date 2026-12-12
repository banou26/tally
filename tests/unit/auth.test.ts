import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'

import { revoke, signIn, validate } from '../../src/auth'

const grant = {
  device_code: 'private',
  user_code: 'VISIBLE',
  verification_uri: 'https://www.twitch.tv/activate?public=true&device-code=VISIBLE',
  expires_in: 60,
  interval: 5,
}
const identity = { client_id: 'app', user_id: '42', login: 'viewer', scopes: ['chat:read', 'chat:edit', 'user:read:follows'] }
const pending = { message: 'authorization_pending' }
const send = vi.fn<typeof fetch>()
const poll = (data: unknown, status = 200) => send.mockResolvedValueOnce(Response.json(data, { status }))
const fields = (index: number) => Object.fromEntries(send.mock.calls[index]?.[1]?.body as URLSearchParams)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', send.mockReset())
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shows only the activation code, respects Twitch polling intervals, then validates the account', async () => {
  poll(grant)
  poll(pending, 400)
  poll({ error: 'slow_down' }, 400)
  poll({ access_token: 'token', refresh_token: 'discard' })
  poll(identity)
  const show = vi.fn()
  const login = signIn('app', show, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(4_999)
  expect(show).toHaveBeenCalledWith({ code: 'VISIBLE', url: grant.verification_uri })
  expect(send).toHaveBeenCalledTimes(1)
  expect(fields(0)).toEqual({ client_id: 'app', scopes: 'chat:read chat:edit user:read:follows' })
  await vi.advanceTimersByTimeAsync(15_000)
  expect(send).toHaveBeenCalledTimes(3)
  await vi.advanceTimersByTimeAsync(1)
  expect(await login).toEqual({ clientId: 'app', token: 'token', login: 'viewer', userId: '42', scopes: identity.scopes })
  expect(fields(1)).toEqual({
    ...fields(0),
    device_code: 'private',
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  })
  expect(send.mock.calls.map(([url]) => url)).toEqual(
    ['device', 'token', 'token', 'token', 'validate'].map(path => 'https://id.twitch.tv/oauth2/' + path),
  )
  expect(send.mock.calls[4]?.[1]).toMatchObject({
    credentials: 'omit', redirect: 'error', cache: 'no-store', headers: { Authorization: 'Bearer token' },
  })
})

it('asks only for the requested clip role and rejects a partial grant', async () => {
  poll(grant)
  poll({ access_token: 'token' })
  poll(identity)
  const result = signIn('app', vi.fn(), new AbortController().signal, 'editor:manage:clips')
  const rejected = expect(result).rejects.toMatchObject({ status: 403 })
  await vi.advanceTimersByTimeAsync(5_000)
  await rejected
  expect(fields(0).scopes).toBe('chat:read chat:edit user:read:follows editor:manage:clips')
})

it('cancels immediately between polls and never retries', async () => {
  poll(grant)
  poll(pending, 400)
  const controller = new AbortController()
  const result = signIn('app', vi.fn(), controller.signal)
  await vi.advanceTimersByTimeAsync(5_000)
  controller.abort()
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(send).toHaveBeenCalledTimes(2)
})

it('stops waiting at expiry even if the poll interval would overrun it', async () => {
  poll({ ...grant, expires_in: 6 })
  poll(pending, 400)
  const result = signIn('app', vi.fn(), new AbortController().signal)
  const rejected = expect(result).rejects.toThrow('expired')
  await vi.advanceTimersByTimeAsync(6_000)
  await rejected
  expect(send).toHaveBeenCalledTimes(2)
})

it('never displays a different activation origin or accepts a different app', async () => {
  poll({ ...grant, verification_uri: 'https://www.twitch.tv.example.org/activate' })
  const show = vi.fn()
  await expect(signIn('app', show, new AbortController().signal)).rejects.toMatchObject({ status: 502 })
  expect(show).not.toHaveBeenCalled()
  poll(identity)
  await expect(validate({ token: 'token', clientId: 'another' })).rejects.toMatchObject({ status: 401 })
})

it('sends revocation in the POST body and accepts an empty response', async () => {
  poll(identity)
  const session = await validate({ token: 'token', clientId: 'app' })
  send.mockResolvedValueOnce(new Response(null))
  await revoke(session)
  expect(send.mock.calls[1]?.[0]).toBe('https://id.twitch.tv/oauth2/revoke')
  expect(send.mock.calls[1]?.[1]?.method).toBe('POST')
  expect(fields(1)).toEqual({ client_id: 'app', token: 'token' })
})
