import type { Frame } from '@fkn/lib'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import type { Session } from '../../src/auth'
import { openExtensionPanel } from '../../src/extension-panel'

type Answer = { allow: boolean }[]
const fkn = vi.hoisted(() => ({
  attachFrame: vi.fn(), cloudLogin: vi.fn(), askPermissions: vi.fn<() => Promise<Answer>>(), requiresNetworkForFrameSignIn: vi.fn(),
}))
vi.mock('../../src/platform', () => ({ default: {
  ...fkn, isExtensionExposed: () => true, readExtensionHandshake: () => ({}), supportsOperation: () => true,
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
  fkn.requiresNetworkForFrameSignIn.mockReturnValue(desktop)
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
})

it('names the widget’s hosts, and Twitch’s sign-in only for a viewer who signed in to Tally', async () => {
  fkn.requiresNetworkForFrameSignIn.mockReturnValue(false)
  const widget = ['supervisor.ext-twitch.tv', 'fixture.ext-twitch.tv']
  for (const session of [undefined, { signal: new AbortController().signal, backend: 'native' } as Session]) {
    const frame = { requestPermissions: async () => [{ allow: true }], goto: vi.fn(async () => {}), evaluate: async () => 'missing' }
    fkn.attachFrame.mockResolvedValueOnce(frame)
    expect(await open(session)).toBe('unavailable')
    expect(fkn.attachFrame).toHaveBeenLastCalledWith(expect.objectContaining({ domains: ['www.twitch.tv'] }))
    expect(frame.goto).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/lake/about'),
      expect.objectContaining({ domains: session ? [...widget, 'twitch.tv'] : widget }))
  }
})

it('a viewer who signed in through FKN’s cloud gets the widget there too, also with FKN Desktop', async () => {
  fkn.requiresNetworkForFrameSignIn.mockReturnValue(true)
  fkn.cloudLogin.mockResolvedValueOnce({ requestPermissions: async () => [{ allow: false }] })
  const session = { signal: new AbortController().signal, backend: 'cloud' } as Session
  expect(await open(session)).toBe('denied')
  expect(fkn.cloudLogin).toHaveBeenCalledWith(expect.objectContaining({ cookies: 'persistent', domains: ['www.twitch.tv'] }))
  expect(fkn.askPermissions).not.toHaveBeenCalled()
  expect(fkn.attachFrame).not.toHaveBeenCalled()
})
