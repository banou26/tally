import type { Frame } from '@fkn/lib'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import type { Session } from '../../src/auth'
import { openExtensionPanel } from '../../src/extension-panel'

const fkn = vi.hoisted(() => ({ attachFrame: vi.fn(), cloudLogin: vi.fn() }))
vi.mock('../../src/platform', () => ({ default: {
  ...fkn, isExtensionExposed: () => true, readExtensionHandshake: () => ({ status: 'ok', operations: [] }),
} }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const open = (session?: Session) => openExtensionPanel({
  session, login: 'lake', panel: { extId: 'fixture', name: 'Sound Alerts' } as never, iframe: {} as HTMLIFrameElement,
  signal: new AbortController().signal, onReady: () => {}, onClose: () => {},
})

it('a viewer may take any time to allow a widget, and only the work around the question is bounded', async () => {
  const limits: AbortController[] = []
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    limits.push(new AbortController())
    return limits.at(-1)!.signal
  })
  const answer = Promise.withResolvers<{ allow: boolean }[]>()
  const frame = { requestPermissions: vi.fn(() => answer.promise), goto: async () => {}, evaluate: vi.fn(() => new Promise(() => {})) }
  fkn.attachFrame.mockResolvedValueOnce(frame as unknown as Frame)
  const failed = expect(open()).rejects.toMatchObject({ name: 'TimeoutError' })
  await vi.waitFor(() => expect(frame.requestPermissions).toHaveBeenCalledOnce())
  limits[0]!.abort(new DOMException('Too slow', 'TimeoutError'))
  expect(limits).toHaveLength(1)
  answer.resolve([{ allow: true }])
  await vi.waitFor(() => expect(frame.evaluate).toHaveBeenCalledOnce())
  limits[1]!.abort(new DOMException('Too slow', 'TimeoutError'))
  await failed
})

it('a viewer who signed in through FKN’s cloud gets the widget there too, also with the extension', async () => {
  fkn.cloudLogin.mockResolvedValueOnce({ requestPermissions: async () => [{ allow: false }] })
  const session = { signal: new AbortController().signal, backend: 'cloud' } as Session
  expect(await open(session)).toBe('denied')
  expect(fkn.cloudLogin).toHaveBeenCalledWith(expect.objectContaining({ cookies: 'persistent', domains: ['www.twitch.tv'] }))
  expect(fkn.attachFrame).not.toHaveBeenCalled()
})
