import type { AttachFrameOptions, Frame } from '@fkn/lib'
import type platform from '../../src/platform'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { accountStatus, connect } from '../../src/auth'

const fixture = () => {
  let url = 'https://www.twitch.tv/login'
  let state = 'login'
  const iframe = {} as HTMLIFrameElement
  const frame = {
    goto: vi.fn(async () => {}),
    currentUrl: async () => url,
    url: () => 'https://www.twitch.tv/login',
    locator: (selector: string) => {
      const visible = () => selector.includes('passport-login-button') ? ['login', 'both'].includes(state)
        : selector.includes('img') ? ['account', 'both'].includes(state)
          : selector.includes('/directory') && url === 'https://www.twitch.tv/'
      return { count: async () => Number(visible()), first: () => ({ isVisible: async () => visible() }) }
    },
  } as unknown as Frame
  const attach = vi.fn<(_options: AttachFrameOptions) => Promise<Frame>>(async () => frame)
  const lib = {
    backend: 'native', attachFrame: attach, isLocatorInvalid: () => false,
    isLocatorUnsupported: () => false, isPermissionDenied: (error: unknown) => error instanceof Error && error.name === 'PermissionDeniedError',
  } as unknown as typeof platform & { backend: 'native' }
  return { lib, frame, attach, iframe, show: (next: string, path = 'https://www.twitch.tv/') => {
    url = path
    state = next
  } }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('never accepts a guest menu, login page, loading state or a different origin', async () => {
  const { frame, show } = fixture()
  expect(await accountStatus(frame)).toBe('guest')
  show('loading')
  expect(await accountStatus(frame)).toBe('pending')
  show('both')
  expect(await accountStatus(frame)).toBe('guest')
  show('account', 'https://www.twitch.tv.example.org/')
  expect(await accountStatus(frame)).toBe('pending')
  show('account', 'https://www.twitch.tv/login')
  expect(await accountStatus(frame)).toBe('pending')
  show('account')
  expect(await accountStatus(frame)).toBe('connected')
})

it('on older FKN extensions requires Twitch navigation as well as the signed-in avatar', async () => {
  const { frame, show } = fixture()
  const unsupported = Object.assign(Error(), { name: 'ExtensionOperationUnsupportedError', operation: 'currentUrl' })
  vi.spyOn(frame, 'currentUrl').mockRejectedValue(unsupported)
  expect(await accountStatus(frame)).toBe('guest')
  show('account', 'https://www.twitch.tv/login')
  expect(await accountStatus(frame)).toBe('pending')
  show('account')
  expect(await accountStatus(frame)).toBe('connected')
  vi.spyOn(frame, 'url').mockReturnValue('https://other.test/')
  expect(await accountStatus(frame)).toBe('pending')
})

it('never turns a refused URL read into an older extension check', async () => {
  const { frame, show } = fixture()
  show('account')
  const denial = Object.assign(Error(), { name: 'PermissionDeniedError' })
  vi.spyOn(frame, 'currentUrl').mockRejectedValue(denial)
  await expect(accountStatus(frame)).rejects.toBe(denial)
})

it('waits for confirmation, then attaches account pages on the same browser session', async () => {
  const { lib, iframe, frame, attach, show } = fixture()
  const result = connect(lib, iframe, new AbortController().signal)
  expect(attach).toHaveBeenCalledWith({ iframe, cookies: 'native', domains: ['www.twitch.tv'], onClose: expect.any(Function) })
  await vi.advanceTimersByTimeAsync(650)
  expect(frame.goto).toHaveBeenCalledWith('https://www.twitch.tv/login', expect.objectContaining({ waitUntil: 'commit' }))
  show('account')
  await vi.advanceTimersByTimeAsync(650)
  const session = (await result)!
  const next = {} as HTMLIFrameElement
  expect(await session.attach(next)).toBe(frame)
  expect(attach).toHaveBeenLastCalledWith(expect.objectContaining({ iframe: next, cookies: 'native', domains: ['www.twitch.tv'] }))
  await session.attach(next, undefined, 'clips')
  expect(attach).toHaveBeenLastCalledWith(expect.objectContaining({ iframe: next, cookies: 'native', domains: ['dashboard.twitch.tv'] }))
  await session.attach(next)
  expect(attach).toHaveBeenLastCalledWith(expect.objectContaining({ domains: ['www.twitch.tv'] }))
  expect(Object.keys(session).sort()).toEqual(['attach', 'backend', 'disconnect', 'signal'])
})

it('reconnect checks an ordinary Twitch page and stops on a guest state', async () => {
  const { lib, iframe, frame } = fixture()
  const result = connect(lib, iframe, new AbortController().signal, true)
  await vi.advanceTimersByTimeAsync(700)
  expect(await result).toBeUndefined()
  expect(frame.goto).toHaveBeenCalledWith('https://www.twitch.tv/directory?no-mobile-redirect=true', expect.any(Object))
  expect(frame.goto).toHaveBeenCalledOnce()
})

it('does not navigate when a pending attachment is cancelled', async () => {
  const { lib, attach, iframe, frame } = fixture()
  const later = Promise.withResolvers<Frame>()
  attach.mockReturnValueOnce(later.promise)
  const controller = new AbortController()
  const result = connect(lib, iframe, controller.signal)
  const stopped = vi.fn()
  void result.catch(stopped)
  controller.abort()
  await vi.advanceTimersByTimeAsync(0)
  expect(stopped).toHaveBeenCalledWith(controller.signal.reason)
  later.resolve(frame)
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(frame.goto).not.toHaveBeenCalled()
})

it('releases a stalled account check immediately when the frame closes mid-navigation', async () => {
  const { lib, iframe, attach, frame } = fixture()
  vi.mocked(frame.goto).mockImplementationOnce(() => new Promise(() => {}))
  const stopped = vi.fn()
  void connect(lib, iframe, new AbortController().signal, true).catch(stopped)
  await vi.advanceTimersByTimeAsync(0)
  expect(frame.goto).toHaveBeenCalledOnce()
  attach.mock.calls[0]![0].onClose!()
  await vi.advanceTimersByTimeAsync(0)
  expect(stopped).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }))
  expect(vi.getTimerCount()).toBe(0)
})

it('ends a login when FKN closes the frame', async () => {
  const { lib, iframe, attach } = fixture()
  const result = connect(lib, iframe, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(200)
  attach.mock.calls[0]![0].onClose!()
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(vi.getTimerCount()).toBe(0)
})

it('retries a document change, but stops polling on a permission refusal', async () => {
  const { lib, iframe, frame } = fixture()
  const lookup = vi.spyOn(frame, 'locator')
  lookup.mockImplementationOnce(() => { throw Error('Navigation') })
  lookup.mockImplementationOnce(() => { throw Object.assign(Error(), { name: 'PermissionDeniedError' }) })
  const result = expect(connect(lib, iframe, new AbortController().signal)).rejects.toMatchObject({ name: 'PermissionDeniedError' })
  await vi.advanceTimersByTimeAsync(1800)
  await result
  expect(lookup).toHaveBeenCalledTimes(2)
})

it('disconnect stops existing frame operations and refuses new requests', async () => {
  const { lib, attach, frame, iframe, show } = fixture()
  show('account')
  const result = connect(lib, iframe, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(700)
  const session = (await result)!
  const stop = vi.fn()
  session.signal.addEventListener('abort', stop)
  const attaching = session.attach(iframe)
  session.disconnect()
  await expect(attaching).rejects.toThrow()
  await expect(session.attach(iframe)).rejects.toThrow()
  session.disconnect()
  expect(stop).toHaveBeenCalledOnce()
  expect(attach).toHaveBeenCalledTimes(2)
  expect(frame.goto).toHaveBeenCalledOnce()
})
