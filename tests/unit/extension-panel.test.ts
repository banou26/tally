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
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const open = (session?: Session) => openExtensionPanel({
  session, login: 'lake', panel: { extId: 'fixture', name: 'Sound Alerts' } as never, iframe: {} as HTMLIFrameElement,
  signal: new AbortController().signal, onReady: () => {}, onClose: () => {},
})

for (const desktop of [false, true]) it('with ' + (desktop ? 'FKN Desktop' : 'the extension') +
  ', a viewer may take any time to allow a widget, and only the work around the questions is bounded', async () => {
  const limits: AbortController[] = []
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    limits.push(new AbortController())
    return limits.at(-1)!.signal
  })
  const network = Promise.withResolvers<Answer>()
  const evaluation = Promise.withResolvers<Answer>()
  const frame = { requestPermissions: vi.fn(() => evaluation.promise), goto: async () => {}, evaluate: vi.fn(() => new Promise(() => {})) }
  fkn.requiresNetworkForFrameSignIn.mockReturnValue(desktop)
  if (desktop) fkn.askPermissions.mockReturnValueOnce(network.promise).mockReturnValueOnce(evaluation.promise)
  fkn.attachFrame.mockResolvedValueOnce(frame as unknown as Frame)
  const failed = expect(open()).rejects.toMatchObject({ name: 'TimeoutError' })
  if (desktop) {
    await vi.waitFor(() => expect(fkn.askPermissions).toHaveBeenCalledOnce())
    expect(limits).toHaveLength(0)
    network.resolve([{ allow: true }])
  }
  // FKN Desktop is asked for Twitch's own page alone. The frame would ask for the widget's hosts too.
  await vi.waitFor(() => expect(desktop ? fkn.askPermissions : frame.requestPermissions).toHaveBeenLastCalledWith([{
    category: 'evaluation', reason: 'Display the Sound Alerts Twitch extension widget', ...(desktop && { hosts: ['www.twitch.tv'] }),
  }]))
  limits[0]!.abort(new DOMException('Too slow', 'TimeoutError'))
  expect(limits).toHaveLength(1)
  evaluation.resolve([{ allow: true }])
  await vi.waitFor(() => expect(frame.evaluate).toHaveBeenCalledOnce())
  limits[1]!.abort(new DOMException('Too slow', 'TimeoutError'))
  await failed
  expect(fkn.askPermissions).toHaveBeenCalledTimes(desktop ? 2 : 0)
  expect(frame.requestPermissions).toHaveBeenCalledTimes(desktop ? 0 : 1)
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
