import { parse, type DocumentNode } from '@0no-co/graphql.web'
import type { Frame } from '@fkn/lib'
import { directoryFrame, frameTask, type Session } from './auth'
import { delay } from './delay'
import { desktopTwitch } from './routes'

/** The non-playing account directory, also used by the follow and notification controls. */
export const accountPath = '/directory/following/channels'

type Variables = Record<string, unknown>
type Operation = { document: DocumentNode, variables: Variables, write: boolean }
type Client = {
  query: (options: { query: DocumentNode, variables: Variables, fetchPolicy: 'no-cache', errorPolicy: 'all' }) => Promise<Reply>
  mutate: (options: { mutation: DocumentNode, variables: Variables, fetchPolicy: 'no-cache' }) => Promise<Reply>
}
type Reply = { data?: unknown, errors?: unknown[] }
type Props = { client?: Client, apolloClient?: Client, value?: Props }
type Component = { memoizedProps?: Props, return?: Component }

// Serialized by FKN. Only the directory's own client applies the viewer's session.
// The provider can move as Twitch wraps the navigation in more components.
const inDirectory = async ({ document: operation, variables, write }: Operation) => {
  if (location.origin !== 'https://www.twitch.tv' || location.pathname !== '/directory/following/channels' ||
    document.querySelector('[data-a-target="login-button"], [data-a-target="passport-login-button"]') ||
    !document.querySelector('[data-a-target="user-menu-toggle"] img') || (write && document.hidden)) return
  const node = document.querySelector('nav a, nav button, [data-a-target="user-menu-toggle"]')
  const key = node && Object.keys(node).find(name => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'))
  if (!node || !key) return
  let component: Component | undefined = Reflect.get(node, key)
  for (let i = 0; component && i < 200; i++, component = component.return) {
    const props = component.memoizedProps
    const client = [props?.client, props?.value?.client, props?.value?.apolloClient, props?.apolloClient]
      .find(item => typeof item?.query === 'function' && typeof item.mutate === 'function')
    if (!client) continue
    try {
      const result = write
        ? await client.mutate({ mutation: operation, variables, fetchPolicy: 'no-cache' })
        : await client.query({ query: operation, variables, fetchPolicy: 'no-cache', errorPolicy: 'all' })
      if (write && result.errors?.length) return
      return result.data
    } catch {
      return
    }
  }
}

/** Only a grant for the selected operation allows Tally to use an existing account page. */
export const grant = async (frame: Frame, signal: AbortSignal, category: 'storage' | 'evaluation' | 'interaction', reason: string) => {
  signal.throwIfAborted()
  const [answer] = await frame.requestPermissions([{ category, reason }])
  signal.throwIfAborted()
  if (!answer?.allow) throw Object.assign(Error('Permission declined.'), { status: 403, category })
}

export class DirectoryUnavailable extends Error {}

/** Pass fixed documents and separate variables, never viewer text as executable source. */
export const accountRequest = async <T>(frame: Frame, signal: AbortSignal, query: string, variables: Variables,
  write = false): Promise<T> => {
  const document = parse(query, { noLocation: true })
  const operation = document.definitions[0]
  if (operation?.kind !== 'OperationDefinition' || operation.operation !== (write ? 'mutation' : 'query') ||
    document.definitions.length !== 1) throw Error('Invalid operation.')
  signal.throwIfAborted()
  const result = await frame.evaluate(inDirectory, { document, variables, write })
  signal.throwIfAborted()
  if (!result || typeof result !== 'object') throw new DirectoryUnavailable('Account request unavailable.')
  return result as T
}

/** Reuse one non-playing directory for a burst of explicit account actions. Drop it when idle or on cancellation. */
export const accountRequests = (session: Session, cancel: AbortSignal) => {
  const active = AbortSignal.any([session.signal, cancel])
  let pending: Promise<Frame> | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  let page: HTMLIFrameElement | undefined
  let tasks = 0
  let closed = new AbortController()
  const release = () => {
    clearTimeout(idle)
    pending = undefined
    closed.abort()
    page?.remove()
    page = undefined
  }
  active.addEventListener('abort', release, { once: true })
  const open = async (signal: AbortSignal) => {
    signal.throwIfAborted()
    const iframe = page = directoryFrame('Twitch account')
    const frame = await session.attach(iframe, () => { if (page === iframe) release() })
    await grant(frame, signal, 'storage', 'Check your Twitch account and the channel you selected')
    await grant(frame, signal, 'evaluation', 'Use your Twitch account for the chat controls you choose')
    await frame.goto(desktopTwitch('https://www.twitch.tv' + accountPath), { waitUntil: 'commit', timeout: 12_000 })
    for (let i = 0; i < 40; i++) {
      signal.throwIfAborted()
      if (await frame.locator('[data-a-target="user-menu-toggle"] img').count({ timeout: 1000 })) return frame
      if (await frame.locator('[data-a-target="login-button"], [data-a-target="passport-login-button"]').count({ timeout: 1000 })) break
      await delay(250, signal)
    }
    throw Error('Missing account.')
  }
  return async <T>(run: (frame: Frame, signal: AbortSignal) => Promise<T>): Promise<T> => {
    active.throwIfAborted()
    clearTimeout(idle)
    if (!pending) closed = new AbortController()
    const signal = AbortSignal.any([active, closed.signal, AbortSignal.timeout(45_000)])
    const connection = pending ??= open(signal)
    let connected = false
    tasks++
    try {
      return await frameTask(signal, async () => {
        const frame = await connection
        connected = true
        signal.throwIfAborted()
        return run(frame, signal)
      })
    } catch (error) {
      if (pending === connection && (!connected || !page?.isConnected || signal.aborted ||
        tasks === 1 && error instanceof DirectoryUnavailable)) release()
      throw error
    } finally {
      if (!--tasks && page) idle = setTimeout(release, 45_000)
    }
  }
}

/** A bounded account transaction. Navigating away cancels outstanding work. */
export type AccountRequests = ReturnType<typeof accountRequests>
