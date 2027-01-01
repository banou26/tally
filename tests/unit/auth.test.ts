import type { AttachFrameOptions, Frame } from '@fkn/lib'
import type platform from '../../src/platform'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { accountStatus, allowed, ask as question, asksForHosts, bounded, connect, isDesktop, refusal, signInAccess } from '../../src/auth'

type HostKind = 'extension' | 'signedOutExtension' | 'desktop'

/** Model cloud, legacy extension, extension 0.1.82+ (`signedOutFrames` + `carryRequests`), and FKN Desktop (`signedOutFrames`, no `carryRequests`). */
const fixture = (backend: 'native' | 'cloud' = 'native', host: boolean | HostKind = false) => {
  const hostKind: HostKind = host === true ? 'desktop' : host === false ? 'extension' : host
  const operations = hostKind === 'desktop'
    ? ['count', 'isVisible', 'textContent', 'signedOutFrames']
    : hostKind === 'signedOutExtension'
      ? ['count', 'isVisible', 'textContent', 'carryRequests', 'signedOutFrames']
      : ['count', 'isVisible', 'textContent', 'carryRequests']
  let url = 'https://www.twitch.tv/login'
  let state = 'login'
  let menu = false
  const iframe = {} as HTMLIFrameElement
  // Stands for Twitch's response to a press of its own control.
  const pressed = vi.fn((_selector: string, _options: { reason?: string }) => {})
  const frame = {
    goto: vi.fn(async () => {}),
    currentUrl: async () => url,
    url: () => 'https://www.twitch.tv/login',
    requestPermissions: vi.fn(async () => [{ allow: true }]),
    clearCookies: vi.fn(async () => {}),
    flushCookies: vi.fn(async () => {}),
    locator: (selector: string) => {
      const visible = () => selector.includes('passport-login-button') ? ['login', 'both'].includes(state)
        : selector.includes('dropdown-logout') ? menu
          : selector.includes('img') ? ['account', 'both'].includes(state)
            : selector.includes('/directory') && url === 'https://www.twitch.tv/'
      return { count: async () => Number(visible()), first: () => ({
        isVisible: async () => visible(),
        click: async (options: { reason?: string }) => {
          if (selector.includes('user-menu-toggle')) menu = true
          pressed(selector, options)
        },
      }) }
    },
  } as unknown as Frame
  const attach = vi.fn<(_options: AttachFrameOptions) => Promise<Frame>>(async () => frame)
  const ask = vi.fn(async (_asks: unknown) => [{ allow: true }])
  const handshake = { status: 'ok' as const, abi: 10, operations }
  const lib = {
    backend, attachFrame: attach, cloudLogin: attach, isLocatorInvalid: () => false,
    readExtensionHandshake: () => handshake,
    supportsOperation: (info: typeof handshake, op: string) => info.status === 'ok' && info.operations.includes(op),
    requiresNetworkForFrameSignIn: () => backend === 'native' && operations.includes('signedOutFrames'), askPermissions: ask,
    isLocatorUnsupported: () => false, isPermissionDenied: (error: unknown) => error instanceof Error && error.name === 'PermissionDeniedError',
  } as unknown as typeof platform & { backend: typeof backend }
  const show = (next: string, path = 'https://www.twitch.tv/') => {
    url = path
    state = next
  }
  const signedIn = async () => {
    show('account')
    const result = connect(lib, iframe, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(700)
    vi.mocked(frame.goto).mockClear()
    attach.mockClear()
    return (await result)!
  }
  return { lib, frame, attach, ask, iframe, show, pressed, signedIn }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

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
  const { lib, iframe, frame, attach, ask, show } = fixture()
  const result = connect(lib, iframe, new AbortController().signal)
  expect(attach).toHaveBeenCalledWith({ iframe, cookies: 'native', domains: ['www.twitch.tv'], onClose: expect.any(Function) })
  await vi.advanceTimersByTimeAsync(650)
  expect(frame.goto).toHaveBeenCalledWith('https://www.twitch.tv/login', expect.objectContaining({ waitUntil: 'commit' }))
  show('account')
  await vi.advanceTimersByTimeAsync(650)
  const session = (await result)!
  const next = {} as HTMLIFrameElement
  await session.attach(next)
  expect(attach).toHaveBeenLastCalledWith(expect.objectContaining({ iframe: next, cookies: 'native', domains: ['www.twitch.tv'] }))
  await session.attach(next, undefined, { hosts: ['dashboard.twitch.tv'] })
  expect(attach).toHaveBeenLastCalledWith(expect.objectContaining({ iframe: next, cookies: 'native', domains: ['dashboard.twitch.tv'] }))
  await session.attach(next)
  expect(attach).toHaveBeenLastCalledWith(expect.objectContaining({ domains: ['www.twitch.tv'] }))
  expect(Object.keys(session).sort()).toEqual(['attach', 'backend', 'disconnect', 'signOut', 'signal'])
  expect(ask).not.toHaveBeenCalled()
})

it('names twitch.tv for each page of an account, with the navigation and never with the attachment', async () => {
  const { lib, frame, attach, iframe, signedIn } = fixture()
  const session = await signedIn()
  for (const host of ['www.twitch.tv', 'dashboard.twitch.tv']) {
    const page = await session.attach(iframe, undefined, { hosts: [host] })
    expect(attach.mock.lastCall![0].domains).toEqual([host])
    await page.goto('https://' + host + '/', { waitUntil: 'commit', timeout: 9000 })
    expect(frame.goto).toHaveBeenLastCalledWith('https://' + host + '/', { waitUntil: 'commit', timeout: 9000, domains: ['twitch.tv'] })
    await page.goto('https://' + host + '/', { domains: ['panel.example.org'] })
    expect(frame.goto).toHaveBeenLastCalledWith('https://' + host + '/', { domains: ['panel.example.org', 'twitch.tv'] })
  }
  void session.signOut(iframe).catch(() => {})
  void connect(lib, iframe, session.signal, true).catch(() => {})
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.mocked(frame.goto).mock.calls.slice(-2).map(([, options]) => options!.domains)).toEqual([['twitch.tv'], ['twitch.tv']])
  session.disconnect()
})

it('names nothing more for Twitch’s own form, and nothing at all in FKN Desktop', async () => {
  const form = fixture()
  await form.signedIn()
  void connect(form.lib, form.iframe, new AbortController().signal).catch(() => {})
  await vi.advanceTimersByTimeAsync(0)
  expect(form.frame.goto).toHaveBeenCalledExactlyOnceWith('https://www.twitch.tv/login', { waitUntil: 'commit', timeout: 15_000 })
  const { lib, frame, iframe, signedIn } = fixture('native', true)
  const session = await signedIn()
  await (await session.attach(iframe)).goto('https://www.twitch.tv/bits')
  void session.signOut(iframe).catch(() => {})
  void connect(lib, iframe, session.signal, true).catch(() => {})
  await vi.advanceTimersByTimeAsync(0)
  expect(frame.goto).toHaveBeenCalledTimes(3)
  for (const [, options] of vi.mocked(frame.goto).mock.calls) expect(options?.domains).toBeUndefined()
  session.disconnect()
})

it('takes a page that keeps loading itself without an account for a guest’s', async () => {
  const { lib, iframe, show, signedIn } = fixture()
  const session = await signedIn()
  const page = await session.attach(iframe)
  const load = () => iframe.onload!(new Event('load'))
  await page.goto('https://www.twitch.tv/directory')
  show('loading')
  load()
  load()
  expect(await accountStatus(page)).toBe('pending')
  load()
  expect(await accountStatus(page)).toBe('guest')
  show('account')
  expect(await accountStatus(page)).toBe('connected')
  show('loading')
  await page.goto('https://www.twitch.tv/directory')
  expect(await accountStatus(page)).toBe('pending')
  const checked = connect(lib, iframe, new AbortController().signal, true)
  await vi.advanceTimersByTimeAsync(5000)
  for (let i = 0; i < 3; i++) load()
  await vi.advanceTimersByTimeAsync(300)
  expect(await checked).toBeUndefined()
})

it('asks FKN Desktop for each site before attaching it, and a refused one opens nothing', async () => {
  const { attach, ask, iframe, signedIn } = fixture('native', true)
  const session = await signedIn()
  await session.attach(iframe)
  expect(ask).toHaveBeenLastCalledWith([{ category: 'network', hosts: ['www.twitch.tv'] }])
  expect(attach).toHaveBeenCalledOnce()
  ask.mockResolvedValueOnce([{ allow: false }])
  await expect(session.attach(iframe, undefined, { hosts: ['dashboard.twitch.tv'] })).rejects.toMatchObject({ name: 'PermissionDeniedError', status: 403 })
  expect(ask).toHaveBeenLastCalledWith([{ category: 'network', hosts: ['dashboard.twitch.tv'] }])
  expect(attach).toHaveBeenCalledOnce()
})

it('an abandoned frame leaves the next automatic check free to ask', async () => {
  const { iframe, signedIn, frame } = fixture()
  const session = await signedIn()
  const page = await session.attach(iframe, undefined, { automatic: true })
  const stop = new AbortController()
  const reply = Promise.withResolvers<Awaited<ReturnType<Frame['requestPermissions']>>>()
  vi.mocked(frame.requestPermissions).mockReturnValueOnce(reply.promise)
  const read = allowed(page, stop.signal, 'evaluation', 'Read chat')
  stop.abort()
  reply.resolve([{ allow: false }] as never)
  expect(await read).toBe(false)
  expect(await allowed(page, session.signal, 'evaluation', 'Read chat')).toBe(true)
  expect(frame.requestPermissions).toHaveBeenCalledTimes(2)
})

it('an older automatic answer cannot undo a later refusal on another page', async () => {
  const { iframe, signedIn, frame } = fixture()
  const session = await signedIn()
  const read = (page: Frame) => allowed(page, session.signal, 'storage', 'Show followed channels')
  const background = await session.attach(iframe, undefined, { automatic: true })
  const explicit = await session.attach(iframe)
  const reply = Promise.withResolvers<Awaited<ReturnType<Frame['requestPermissions']>>>()
  vi.mocked(frame.requestPermissions).mockReturnValueOnce(reply.promise).mockResolvedValueOnce([{ allow: false }] as never)
  const earlier = read(background)
  expect(await read(explicit)).toBe(false)
  reply.resolve([{ allow: true }] as never)
  await earlier
  expect(await read(background)).toBe(false)
  expect(frame.requestPermissions).toHaveBeenCalledTimes(2)
  expect(await read(explicit)).toBe(true)
  expect(await read(background)).toBe(true)
})

it('a declined row stays quiet with storage unavailable and a press can enable it again', async () => {
  const { lib, ask, iframe, signedIn, frame } = fixture()
  const session = await signedIn()
  const noStorage = () => { throw Error('Storage unavailable') }
  vi.stubGlobal('localStorage', { getItem: noStorage, setItem: noStorage, removeItem: noStorage })
  try {
    ask.mockResolvedValueOnce([{ allow: true }, { allow: true }, { allow: false }])
    expect(await signInAccess(lib, session.signal, false)).toBe(true)
    const check = async (automatic: boolean) => allowed(await session.attach(iframe, undefined, { automatic }),
      session.signal, 'evaluation', 'Read chat')
    expect(await check(true)).toBe(false)
    expect(frame.requestPermissions).not.toHaveBeenCalled()
    expect(await check(false)).toBe(true)
    expect(await check(true)).toBe(true)
    expect(frame.requestPermissions).toHaveBeenCalledTimes(2)
  } finally { vi.unstubAllGlobals() }
})

it('reconnect checks an ordinary Twitch page and stops on a guest state', async () => {
  const { lib, iframe, frame } = fixture()
  const result = connect(lib, iframe, new AbortController().signal, true)
  await vi.advanceTimersByTimeAsync(700)
  expect(await result).toBeUndefined()
  expect(frame.goto).toHaveBeenCalledWith('https://www.twitch.tv/directory?no-mobile-redirect=true',
    expect.objectContaining({ domains: ['twitch.tv'] }))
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
  const later = Promise.withResolvers<Frame>()
  attach.mockReturnValueOnce(later.promise)
  const attaching = session.attach(iframe)
  await vi.advanceTimersByTimeAsync(0)
  session.disconnect()
  later.resolve(frame)
  await expect(attaching).rejects.toThrow()
  await expect(session.attach(iframe)).rejects.toThrow()
  session.disconnect()
  expect(stop).toHaveBeenCalledOnce()
  expect(attach).toHaveBeenCalledTimes(2)
  expect(frame.goto).toHaveBeenCalledOnce()
})

const logOutControl = expect.stringContaining('dropdown-logout')
const asked = [{ category: 'interaction', reason: 'Log out of Twitch' }]

it('logs out through Twitch\u2019s own control with permission, and waits for the guest page', async () => {
  const { frame, attach, iframe, show, pressed, signedIn } = fixture()
  const session = await signedIn()
  pressed.mockImplementation(selector => { if (selector.includes('dropdown-logout')) show('login') })
  const result = session.signOut(iframe)
  await vi.advanceTimersByTimeAsync(4000)
  expect(await result).toBe(true)
  expect(attach).toHaveBeenCalledWith({ iframe, cookies: 'native', domains: ['www.twitch.tv'], onClose: undefined })
  expect(frame.goto).toHaveBeenCalledWith('https://www.twitch.tv/directory?no-mobile-redirect=true', expect.objectContaining({ waitUntil: 'commit' }))
  expect(frame.requestPermissions).toHaveBeenCalledWith(asked)
  expect(pressed.mock.calls).toEqual([
    [expect.stringContaining('user-menu-toggle'), expect.objectContaining({ reason: 'Log out of Twitch' })],
    [logOutControl, expect.objectContaining({ reason: 'Log out of Twitch' })],
  ])
  expect(frame.clearCookies).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('a declined permission presses nothing and reports that Twitch stays signed in', async () => {
  const { frame, iframe, pressed, signedIn } = fixture()
  const session = await signedIn()
  vi.mocked(frame.requestPermissions).mockResolvedValue([{ allow: false }] as never)
  const result = session.signOut(iframe)
  await vi.advanceTimersByTimeAsync(2000)
  expect(await result).toBe(false)
  expect(pressed).not.toHaveBeenCalled()
})

it('a Twitch session that already ended needs no permission and no press', async () => {
  const { frame, iframe, show, pressed, signedIn } = fixture()
  const session = await signedIn()
  show('login')
  const result = session.signOut(iframe)
  await vi.advanceTimersByTimeAsync(2000)
  expect(await result).toBe(true)
  expect(frame.requestPermissions).not.toHaveBeenCalled()
  expect(pressed).not.toHaveBeenCalled()
})

it('never presses the control once it reads Log In for a guest', async () => {
  const { iframe, show, pressed, signedIn } = fixture()
  const session = await signedIn()
  pressed.mockImplementation(selector => { if (selector.includes('user-menu-toggle')) show('login') })
  const result = session.signOut(iframe)
  await vi.advanceTimersByTimeAsync(4000)
  expect(await result).toBe(true)
  expect(pressed).not.toHaveBeenCalledWith(logOutControl, expect.anything())
})

it('a log out Twitch never confirms ends at the time limit', async () => {
  const { iframe, pressed, signedIn } = fixture()
  const session = await signedIn()
  const ended = vi.fn()
  const failed = expect(session.signOut(iframe).finally(ended)).rejects.toMatchObject({ name: 'TimeoutError' })
  await vi.advanceTimersByTimeAsync(44_000)
  expect(pressed).toHaveBeenCalledWith(logOutControl, expect.anything())
  expect(ended).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(4000)
  await failed
  expect(vi.getTimerCount()).toBe(0)
})

it('a limit stands still while the viewer reads a question, and begins again with the answer', async () => {
  const answer = Promise.withResolvers<void>()
  const ended = vi.fn()
  const work = bounded(new AbortController().signal, 45_000, async active => {
    await new Promise(resolve => setTimeout(resolve, 30_000))
    await question(answer.promise, active)
    await new Promise(() => {})
  })
  const failed = expect(work.finally(ended)).rejects.toMatchObject({ name: 'TimeoutError' })
  await vi.advanceTimersByTimeAsync(3_600_000)
  answer.resolve()
  await vi.advanceTimersByTimeAsync(44_900)
  expect(ended).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(200)
  await failed
  expect(vi.getTimerCount()).toBe(0)
})

it('a question that nobody waits for any more holds up nothing else', async () => {
  const left = new AbortController()
  const never = new Promise<void>(() => {})
  const work = expect(bounded(left.signal, 45_000, active => question(never, active))).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(10_000)
  left.abort()
  await work
  const next = expect(bounded(new AbortController().signal, 45_000, () => never)).rejects.toMatchObject({ name: 'TimeoutError' })
  await vi.advanceTimersByTimeAsync(45_100)
  await next
})

it('a log out waits for the answer to FKN Desktop’s question, and a refusal keeps the session', async () => {
  const { attach, ask, iframe, signedIn } = fixture('native', true)
  const session = await signedIn()
  const answer = Promise.withResolvers<{ allow: boolean }[]>()
  ask.mockReturnValueOnce(answer.promise)
  const result = session.signOut(iframe)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(ask).toHaveBeenCalled()
  answer.resolve([{ allow: false }])
  expect(await result).toBe(false)
  expect(attach).not.toHaveBeenCalled()
  expect(session.signal.aborted).toBe(false)
})

it('counts a press the page navigates under once the guest page shows', async () => {
  const { iframe, show, pressed, signedIn } = fixture()
  const session = await signedIn()
  pressed.mockImplementation(selector => {
    if (!selector.includes('dropdown-logout')) return
    show('login')
    throw Error('The document was replaced')
  })
  const result = session.signOut(iframe)
  await vi.advanceTimersByTimeAsync(4000)
  expect(await result).toBe(true)
})

it('a refused press is final', async () => {
  const { iframe, pressed, signedIn } = fixture()
  const session = await signedIn()
  pressed.mockImplementation(selector => {
    if (selector.includes('dropdown-logout')) throw Object.assign(Error(), { name: 'PermissionDeniedError' })
  })
  const failed = expect(session.signOut(iframe)).rejects.toMatchObject({ name: 'PermissionDeniedError' })
  await vi.advanceTimersByTimeAsync(4000)
  await failed
})

it('gives up on an attachment that never arrives', async () => {
  const { attach, iframe, signedIn } = fixture('cloud')
  const session = await signedIn()
  attach.mockReturnValueOnce(new Promise(() => {}))
  const failed = expect(session.signOut(iframe)).rejects.toMatchObject({ name: 'TimeoutError' })
  await vi.advanceTimersByTimeAsync(46_000)
  await failed
})

it('on the cloud, clears FKN\u2019s jar without loading Twitch or asking', async () => {
  const { frame, attach, iframe, pressed, signedIn } = fixture('cloud')
  const session = await signedIn()
  expect(await session.signOut(iframe)).toBe(true)
  expect(attach).toHaveBeenCalledWith({ iframe, cookies: 'persistent', domains: ['www.twitch.tv'], onClose: undefined })
  expect(frame.clearCookies).toHaveBeenCalledExactlyOnceWith()
  expect(frame.goto).not.toHaveBeenCalled()
  expect(frame.requestPermissions).not.toHaveBeenCalled()
  expect(pressed).not.toHaveBeenCalled()
})

it('a disconnected session refuses to log out', async () => {
  const { attach, iframe, signedIn } = fixture()
  const session = await signedIn()
  session.disconnect()
  await expect(session.signOut(iframe)).rejects.toMatchObject({ name: 'AbortError' })
  expect(attach).not.toHaveBeenCalled()
})

it('on the cloud, commits Twitch\u2019s new cookies to FKN\u2019s jar before the session is handed over', async () => {
  const { lib, frame, iframe, show } = fixture('cloud')
  let release = () => {}
  vi.mocked(frame.flushCookies).mockImplementation(() => new Promise<void>(resolve => { release = resolve }))
  show('account')
  let session: unknown
  const result = connect(lib, iframe, new AbortController().signal).then(value => session = value)
  await vi.advanceTimersByTimeAsync(700)
  expect(frame.flushCookies).toHaveBeenCalledExactlyOnceWith()
  expect(vi.mocked(frame.goto).mock.calls[0]?.[1]).not.toHaveProperty('domains')
  expect(session).toBeUndefined()
  release()
  expect(await result).toBeDefined()
})

it('a flush FKN cannot answer does not undo a completed sign-in', async () => {
  const { lib, frame, iframe, show } = fixture('cloud')
  vi.mocked(frame.flushCookies).mockRejectedValue(Object.assign(Error(), { name: 'TimeoutError' }))
  show('account')
  const result = connect(lib, iframe, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(700)
  expect(await result).toBeDefined()
})

it('a sign-in cancelled during the flush ends at once', async () => {
  const { lib, frame, iframe, show } = fixture('cloud')
  vi.mocked(frame.flushCookies).mockImplementation(() => new Promise<void>(() => {}))
  show('account')
  const controller = new AbortController()
  const outcome = connect(lib, iframe, controller.signal).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(700)
  expect(frame.flushCookies).toHaveBeenCalledOnce()
  controller.abort()
  expect(await outcome).toHaveProperty('name', 'AbortError')
})

it('flushes only a new cloud sign-in, never a restore or the browser\u2019s own session', async () => {
  const cloud = fixture('cloud')
  cloud.show('account')
  const restored = connect(cloud.lib, cloud.iframe, new AbortController().signal, true)
  await vi.advanceTimersByTimeAsync(700)
  expect(await restored).toBeDefined()
  expect(vi.mocked(cloud.frame.goto).mock.calls[0]?.[1]).not.toHaveProperty('domains')
  expect(cloud.frame.flushCookies).not.toHaveBeenCalled()
  const native = fixture()
  await native.signedIn()
  expect(native.frame.flushCookies).not.toHaveBeenCalled()
})

it('distinguishes extension 0.1.82+ from FKN Desktop and keeps reload counting for sign-out and ended sessions', async () => {
  const cloud = fixture('cloud', 'signedOutExtension')
  const legacy = fixture('native', 'extension')
  const ext82 = fixture('native', 'signedOutExtension')
  const desk = fixture('native', 'desktop')
  expect([asksForHosts(cloud.lib), isDesktop(cloud.lib)]).toEqual([false, false])
  expect([asksForHosts(legacy.lib), isDesktop(legacy.lib)]).toEqual([false, false])
  expect([asksForHosts(ext82.lib), isDesktop(ext82.lib)]).toEqual([true, false])
  expect([asksForHosts(desk.lib), isDesktop(desk.lib)]).toEqual([true, true])

  const session = await ext82.signedIn()
  ext82.pressed.mockImplementation(selector => {
    if (!selector.includes('dropdown-logout')) return
    ext82.show('loading')
    for (let i = 0; i < 3; i++) ext82.iframe.onload?.(new Event('load'))
  })
  const signingOut = session.signOut(ext82.iframe)
  await vi.advanceTimersByTimeAsync(4000)
  expect(await signingOut).toBe(true)
  expect(ext82.ask).toHaveBeenCalledWith([{ category: 'network', hosts: ['www.twitch.tv'], reason: undefined }])
  expect(ext82.frame.goto).toHaveBeenLastCalledWith('https://www.twitch.tv/directory?no-mobile-redirect=true',
    expect.objectContaining({ domains: ['twitch.tv'] }))

  ext82.show('loading')
  const reconnecting = connect(ext82.lib, ext82.iframe, new AbortController().signal, true)
  await vi.advanceTimersByTimeAsync(600)
  for (let i = 0; i < 3; i++) ext82.iframe.onload?.(new Event('load'))
  await vi.advanceTimersByTimeAsync(300)
  expect(await reconnecting).toBeUndefined()
  expect(ext82.frame.goto).toHaveBeenLastCalledWith('https://www.twitch.tv/directory?no-mobile-redirect=true',
    expect.objectContaining({ domains: ['twitch.tv'] }))
})

it('shows host-specific refusal guidance for Desktop, extension 0.1.82+, and legacy/cloud', async () => {
  const desk = fixture('native', 'desktop')
  const deskSession = await desk.signedIn()
  desk.ask.mockResolvedValueOnce([{ allow: false }])
  expect(await deskSession.signOut(desk.iframe)).toBe(false)
  expect(refusal()).toBe('Twitch access declined. If FKN Desktop no longer asks, restart it.')

  const ext82 = fixture('native', 'signedOutExtension')
  const extSession = await ext82.signedIn()
  ext82.ask.mockResolvedValueOnce([{ allow: false }])
  expect(await extSession.signOut(ext82.iframe)).toBe(false)
  expect(refusal()).toBe('Twitch access declined. If FKN Extension no longer asks, clear the refusal in its toolbar popup.')

  const legacy = fixture('native', 'extension')
  const legacySession = await legacy.signedIn()
  await legacySession.attach(legacy.iframe)
  expect(refusal()).toBe('Twitch access declined.')
})
