import type { Frame } from '@fkn/lib'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import type { Session } from '../../src/auth'
import { openExtensionPanel } from '../../src/extension-panel'

type Answer = { allow: boolean }[]
type HostKind = 'extension' | 'signedOutExtension' | 'desktop'
const fkn = vi.hoisted(() => ({
  attachFrame: vi.fn(), cloudLogin: vi.fn(), askPermissions: vi.fn<() => Promise<Answer>>(),
  requiresNetworkForFrameSignIn: vi.fn(),
  host: 'extension' as HostKind,
}))
const setHost = (host: HostKind) => {
  fkn.host = host
  fkn.requiresNetworkForFrameSignIn.mockReturnValue(host !== 'extension')
}
vi.mock('../../src/platform', () => ({ default: {
  ...fkn,
  isExtensionExposed: () => true,
  readExtensionHandshake: () => ({
    status: 'ok', abi: 10,
    operations: fkn.host === 'desktop' ? ['textContent', 'signedOutFrames']
      : fkn.host === 'signedOutExtension' ? ['textContent', 'carryRequests', 'signedOutFrames']
        : ['textContent', 'carryRequests'],
  }),
  supportsOperation: (info: { status: string, operations: string[] }, op: string) =>
    info.status === 'ok' && info.operations.includes(op),
} }))

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

const open = (session?: Session) => openExtensionPanel({
  session, login: 'lake', panel: { extId: 'fixture', name: 'Sound Alerts' } as never, iframe: {} as HTMLIFrameElement,
  signal: new AbortController().signal, onReady: () => {}, onClose: () => {},
})

for (const desktop of [false, true]) it('with ' + (desktop ? 'FKN Desktop' : 'the extension') +
  ', a viewer may take any time to allow a widget, and only the work around the questions is bounded', async () => {
  vi.useFakeTimers()
  const network = Promise.withResolvers<Answer>()
  const evaluation = Promise.withResolvers<Answer>()
  const frame = { requestPermissions: vi.fn(() => evaluation.promise), goto: async () => {}, evaluate: vi.fn(() => new Promise(() => {})) }
  setHost(desktop ? 'desktop' : 'extension')
  if (desktop) fkn.askPermissions.mockReturnValueOnce(network.promise).mockReturnValueOnce(evaluation.promise)
  fkn.attachFrame.mockResolvedValueOnce(frame as unknown as Frame)
  const ended = vi.fn()
  const failed = expect(open().finally(ended)).rejects.toMatchObject({ name: 'TimeoutError' })
  if (desktop) {
    await vi.advanceTimersByTimeAsync(600_000)
    expect(fkn.askPermissions).toHaveBeenCalledOnce()
    network.resolve([{ allow: true }])
  }
  await vi.advanceTimersByTimeAsync(600_000)
  // FKN Desktop is asked for Twitch's own page alone. The frame would ask for the widget's hosts too.
  expect(desktop ? fkn.askPermissions : frame.requestPermissions).toHaveBeenLastCalledWith([{
    category: 'evaluation', reason: 'Display the Sound Alerts Twitch extension widget', ...(desktop && { hosts: ['www.twitch.tv'] }),
  }])
  evaluation.resolve([{ allow: true }])
  await vi.advanceTimersByTimeAsync(44_000)
  expect(frame.evaluate).toHaveBeenCalledOnce()
  expect(ended).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2000)
  await failed
  expect(fkn.askPermissions).toHaveBeenCalledTimes(desktop ? 2 : 0)
  expect(frame.requestPermissions).toHaveBeenCalledTimes(desktop ? 0 : 1)
  if (!desktop) expect(fkn.attachFrame).toHaveBeenLastCalledWith(expect.objectContaining({ signIn: false }))
  else expect(fkn.attachFrame.mock.lastCall![0]).not.toHaveProperty('signIn')
})

it('names the widget’s hosts, and Twitch’s sign-in only for a viewer who signed in to Tally', async () => {
  setHost('extension')
  const widget = ['supervisor.ext-twitch.tv', 'fixture.ext-twitch.tv']
  for (const session of [undefined, { signal: new AbortController().signal, backend: 'native' } as Session]) {
    const frame = { requestPermissions: async () => [{ allow: true }], goto: vi.fn(async () => {}), evaluate: async () => 'missing' }
    fkn.attachFrame.mockResolvedValueOnce(frame)
    expect(await open(session)).toBe('unavailable')
    expect(fkn.attachFrame).toHaveBeenLastCalledWith(expect.objectContaining({
      domains: ['www.twitch.tv'],
      ...(session ? {} : { signIn: false }),
    }))
    expect(frame.goto).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/lake/about'),
      expect.objectContaining({ domains: session ? [...widget, 'twitch.tv'] : widget }))
  }
})

it('on extension 0.1.82+, a guest widget uses signIn: false without Network ask while a signed-in widget asks only for www.twitch.tv', async () => {
  setHost('signedOutExtension')
  const widget = ['supervisor.ext-twitch.tv', 'fixture.ext-twitch.tv']
  const guestFrame = { requestPermissions: vi.fn(async () => [{ allow: true }]), goto: vi.fn(async () => {}), evaluate: async () => 'missing' }
  fkn.attachFrame.mockResolvedValueOnce(guestFrame)
  expect(await open(undefined)).toBe('unavailable')
  expect(fkn.attachFrame).toHaveBeenLastCalledWith(expect.objectContaining({ domains: ['www.twitch.tv'], signIn: false }))
  expect(fkn.askPermissions).not.toHaveBeenCalled()
  expect(guestFrame.requestPermissions).toHaveBeenCalledExactlyOnceWith([{
    category: 'evaluation', reason: 'Display the Sound Alerts Twitch extension widget',
  }])
  expect(guestFrame.goto).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/lake/about'),
    expect.objectContaining({ domains: widget }))

  fkn.askPermissions.mockClear()
  const signedFrame = { requestPermissions: vi.fn(async () => [{ allow: true }]), goto: vi.fn(async () => {}), evaluate: async () => 'missing' }
  fkn.attachFrame.mockResolvedValueOnce(signedFrame)
  fkn.askPermissions.mockResolvedValueOnce([{ allow: true }])
  const session = { signal: new AbortController().signal, backend: 'native' } as Session
  expect(await open(session)).toBe('unavailable')
  expect(fkn.askPermissions).toHaveBeenCalledExactlyOnceWith([{
    category: 'network', hosts: ['www.twitch.tv'], reason: 'Display the Sound Alerts Twitch extension widget',
  }])
  const signedAttach = fkn.attachFrame.mock.lastCall![0]
  expect(signedAttach).toMatchObject({ domains: ['www.twitch.tv'] })
  expect(signedAttach).not.toHaveProperty('signIn')
  expect(signedFrame.requestPermissions).toHaveBeenCalledExactlyOnceWith([{
    category: 'evaluation', reason: 'Display the Sound Alerts Twitch extension widget',
  }])
  expect(signedFrame.goto).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/lake/about'),
    expect.objectContaining({ domains: [...widget, 'twitch.tv'] }))
})

it('a viewer who signed in through FKN’s cloud gets the widget there too, also with FKN Desktop', async () => {
  setHost('desktop')
  fkn.cloudLogin.mockResolvedValueOnce({ requestPermissions: async () => [{ allow: false }] })
  const session = { signal: new AbortController().signal, backend: 'cloud' } as Session
  expect(await open(session)).toBe('denied')
  expect(fkn.cloudLogin).toHaveBeenCalledWith(expect.objectContaining({ cookies: 'persistent', domains: ['www.twitch.tv'] }))
  expect(fkn.askPermissions).not.toHaveBeenCalled()
  expect(fkn.attachFrame).not.toHaveBeenCalled()
})
