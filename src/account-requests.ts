import { parse, type DocumentNode } from '@0no-co/graphql.web'
import type { Frame } from '@fkn/lib'
import { allowed, bounded, directoryFrame, frameTask, type Session } from './auth'
import { delay } from './delay'
import { desktopTwitch } from './routes'

/** The non-playing account directory, also used by the follow and notification controls. */
export const accountPath = '/directory/following/channels'

type Variables = Record<string, unknown>
type Operation = { document: DocumentNode, variables: Variables, write: boolean, recording?: string, live?: string }
type PlaybackGrant = { authorization?: { isForbidden?: boolean }, signature?: string, value?: string }
type Client = {
  query: (options: { query: DocumentNode, variables: Variables, fetchPolicy: 'no-cache', errorPolicy: 'all' }) => Promise<Reply>
  mutate: (options: { mutation: DocumentNode, variables: Variables, fetchPolicy: 'no-cache' }) => Promise<Reply>
}
type Reply = { data?: unknown, errors?: unknown[] }
type Props = { client?: Client, apolloClient?: Client, value?: Props }
type Component = { memoizedProps?: Props, return?: Component }

// Serialized by FKN. Only the directory's own client applies the viewer's session.
// The provider can move as Twitch wraps the navigation in more components.
const inDirectory = async ({ document: operation, variables, write, recording, live }: Operation) => {
  const connected = () => location.origin === 'https://www.twitch.tv' && location.pathname === '/directory/following/channels' &&
    !document.querySelector('[data-a-target="login-button"], [data-a-target="passport-login-button"]') &&
    !!document.querySelector('[data-a-target="user-menu-toggle"] img')
  if (!connected() || (write && document.hidden)) return
  const node = document.querySelector('nav a, nav button, [data-a-target="user-menu-toggle"]')
  const key = node && Object.keys(node).find(name => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'))
  if (!node || !key) return live ? null : undefined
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
      if ((write || recording || live) && result.errors?.length) return
      if (recording || live) {
        // Redeem the grant here. Only approved variants or a refusal category
        // may leave the directory, never a credential or the account response.
        const data = result.data as {
          currentUser?: { id?: string }, video?: { id?: string },
          user?: { login?: string, self?: { subscriptionBenefit?: { id?: string } | null } }
          videoPlaybackAccessToken?: PlaybackGrant
          streamPlaybackAccessToken?: PlaybackGrant
        } | undefined
        const grant = live ? data?.streamPlaybackAccessToken : data?.videoPlaybackAccessToken
        if (write || !data || !/^[1-9]\d{0,19}$/.test(data.currentUser?.id ?? '') || grant?.authorization?.isForbidden !== false ||
          typeof grant.value !== 'string' || !grant.value || typeof grant.signature !== 'string' || !grant.signature) return
        if (live) {
          const benefit = data.user?.self?.subscriptionBenefit?.id
          if (recording || !/^[a-z0-9_]{1,25}$/.test(live) || variables.login !== live || data.user?.login !== live ||
            typeof benefit !== 'string' || !benefit) return
          const access = JSON.parse(grant.value)
          if (access?.channel !== live || String(access?.user_id) !== data.currentUser?.id) return
        } else if (!recording || !/^\d{1,24}$/.test(recording) || variables.vodID !== recording || data.video?.id !== recording) return
        const url = new URL('https://usher.ttvnw.net/' + (live ? 'api/channel/hls/' + live : 'vod/' + recording) + '.m3u8')
        url.search = new URLSearchParams(live
          ? { allow_source: 'true', allow_audio_only: 'true', token: grant.value, sig: grant.signature }
          : { allow_source: 'true', nauth: grant.value, nauthsig: grant.signature }).toString()
        const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) })
        if (live && response.status !== 200) {
          void response.body?.cancel().catch(() => {})
          if (!response.headers.has('Retry-After') && [408, 500, 502, 503, 504].includes(response.status)) return null
          return
        }
        if (recording && response.status === 403 && connected()) {
          void response.body?.cancel().catch(() => {})
          // Twitch can allow the initial lookup and still withhold every rendition.
          // A partial quality limit or a bare 403 cannot tell us a subscription is needed.
          try {
            const access = JSON.parse(grant.value)
            const limits = access?.chansub?.restricted_bitrates
            if (String(access?.vod_id) === recording && String(access?.user_id) === data.currentUser?.id &&
              Array.isArray(limits) && limits.includes('chunked') && limits.includes('audio_only') &&
              limits.some(item => typeof item === 'string' && /^\d+p\d*$/.test(item))) {
              return { denied: 'subscription' }
            }
          } catch { /* Opaque grants carry no readable reason. */ }
          return { denied: 'account' }
        }
        if (response.status !== 200 || Number(response.headers.get('content-length')) > 131072) return
        const reader = response.body?.getReader()
        if (!reader) return
        const decoder = new TextDecoder()
        let text = ''
        let length = 0
        while (true) {
          const part = await reader.read()
          if (part.done) break
          length += part.value.byteLength
          if (length > 131072) {
            await reader.cancel()
            return
          }
          text += decoder.decode(part.value, { stream: true })
        }
        text += decoder.decode()
        if (!connected()) return
        const lines = text.split(/\r?\n/)
        if (lines[0] !== '#EXTM3U') return
        const variants = ['#EXTM3U']
        for (let i = 1; i < lines.length; i++) {
          const line = lines[i]!
          if (!line.startsWith('#EXT-X-STREAM-INF:')) continue
          const next = URL.parse(lines[i + 1] ?? '')
          if (next?.protocol !== 'https:' || next.username || next.password || next.port || next.hash ||
            !next.pathname.endsWith('.m3u8')) continue
          if (live ? !next.hostname.endsWith('.playlist.ttvnw.net') :
            !/^[a-z0-9]+\.cloudfront\.net$|\.ttvnw\.net$/.test(next.hostname)) continue
          if ([...next.searchParams.keys()].some(key => /^(?:nauth|nauthsig|token|sig|signature|authorization|oauth)$/i.test(key))) continue
          const decoded = decodeURIComponent(next.href)
          if ([grant.value, grant.signature].some(value => line.includes(value) || next.href.includes(value) || decoded.includes(value))) continue
          const attributes = line.slice('#EXT-X-STREAM-INF:'.length).match(/(?:^|,)(?:BANDWIDTH=\d+|RESOLUTION=\d+x\d+|FRAME-RATE=\d+(?:\.\d+)?|CODECS="[a-z0-9, ._-]+"|VIDEO="[a-z0-9_-]+"|VIDEO-RANGE=(?:SDR|PQ|HLG))(?=,|$)/gi)
            ?.map(part => part.replace(/^,/, '')).filter(part => live || !part.startsWith('VIDEO'))
          if (attributes?.some(part => part.startsWith('BANDWIDTH='))) variants.push('#EXT-X-STREAM-INF:' + attributes.join(','), next.href)
        }
        return variants.length > 1 ? variants.join('\n') + '\n' : undefined
      }
      return result.data
    } catch (error) {
      if (live && (error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError')) return null
      return
    }
  }
  // The navigation avatar can render before the signed-in client is ready.
  if (live && connected()) return null
}

/** Only a grant for the selected operation allows Tally to use an existing account page. */
export const grant = async (frame: Frame, signal: AbortSignal, category: 'storage' | 'evaluation' | 'interaction', reason: string) => {
  signal.throwIfAborted()
  // A no counts even when the request it was for has ended meanwhile.
  if (!await allowed(frame, signal, category, reason)) throw Object.assign(Error('Permission declined.'), { status: 403, category })
  signal.throwIfAborted()
}

export class DirectoryUnavailable extends Error {}

/** Pass fixed documents and separate variables, never viewer text as executable source. */
export const accountRequest = async <T>(frame: Frame, signal: AbortSignal, query: string, variables: Variables,
  write = false): Promise<T> => {
  const document = parse(query, { noLocation: true })
  const operation = document.definitions[0]
  if (operation?.kind !== 'OperationDefinition' || operation.operation !== (write ? 'mutation' : 'query') ||
    document.definitions.length !== 1) throw Error('Invalid operation.')
  const result = await bounded(signal, 45_000, () => frame.evaluate(inDirectory, { document, variables, write }))
  signal.throwIfAborted()
  if (!result || typeof result !== 'object') throw new DirectoryUnavailable('Account request unavailable.')
  return result as T
}

/** Reuse one non-playing directory for a burst of explicit account actions. Drop it when idle or on cancellation. */
export const accountRequests = (session: Session, cancel: AbortSignal, purpose: 'chat' | 'recording' | 'live' | 'clip' | 'broadcasts' | 'drops' = 'chat') => {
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
  const open = (cancel: AbortSignal) => bounded(cancel, 45_000, async signal => {
    const iframe = page = directoryFrame(purpose === 'live' ? 'Subscriber playback' : 'Twitch account')
    const frame = await session.attach(iframe, () => { if (page === iframe) release() }, {
      automatic: purpose === 'live' || purpose === 'recording' || purpose === 'broadcasts' || purpose === 'drops',
    })
    await grant(frame, signal, 'storage', 'Check your Twitch account and the channel you selected')
    await grant(frame, signal, 'evaluation', {
      live: 'Use your Twitch subscription for live playback on this channel',
      recording: 'Check whether your Twitch account can play this recording',
      broadcasts: 'Show recent broadcasts from the channels you follow',
      drops: 'Show your Twitch Drops and campaign progress',
      chat: 'Use your Twitch account for the chat controls you choose',
      clip: 'Make the Twitch clips you choose',
    }[purpose])
    await frame.goto(desktopTwitch('https://www.twitch.tv' + accountPath), { waitUntil: 'commit', timeout: 12_000 })
    for (let i = 0; i < 40; i++) {
      signal.throwIfAborted()
      if (await frame.locator('[data-a-target="user-menu-toggle"] img').count({ timeout: 1000 })) return frame
      if (await frame.locator('[data-a-target="login-button"], [data-a-target="passport-login-button"]').count({ timeout: 1000 })) {
        throw Object.assign(Error('Twitch session ended.'), { status: 401 })
      }
      await delay(250, signal)
    }
    throw Error('Missing account.')
  })
  return async <T>(run: (frame: Frame, signal: AbortSignal) => Promise<T>): Promise<T> => {
    active.throwIfAborted()
    clearTimeout(idle)
    if (!pending) closed = new AbortController()
    // Each step below has a limit of its own. This one frees whoever waits for a question that lost its answer.
    const signal = AbortSignal.any([active, closed.signal, AbortSignal.timeout(600_000)])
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
      const stuck = error instanceof DirectoryUnavailable || error instanceof Error && error.name === 'TimeoutError'
      if (pending === connection && (!connected || !page?.isConnected || signal.aborted || tasks === 1 && stuck)) release()
      throw error
    } finally {
      if (!--tasks && page) idle = setTimeout(release, 45_000)
    }
  }
}

/** A bounded account transaction. Navigating away cancels outstanding work. */
export type AccountRequests = ReturnType<typeof accountRequests>

/** Read a fresh, channel-specific decision inside the connected directory.
 * A channel player can consume its own startup response before Tally sees it. */
export const liveDecision = (frame: Frame, login: string) => {
  const document = parse(`query TallyLivePlayback($login: String!) {
    currentUser { id }
    user(login: $login) { login self { subscriptionBenefit { id } } }
    streamPlaybackAccessToken(channelName: $login, params: { platform: "web", playerBackend: "mediaplayer", playerType: "site" }) {
      authorization { isForbidden } signature value
    }
  }`, { noLocation: true })
  return frame.evaluate(inDirectory, { document, variables: { login }, live: login, write: false })
}

/** A single, non-playing account check. Close the directory as soon as the recording decision arrives. */
export const viewerRecording = (session: Session, id: string, cancel: AbortSignal) => bounded(cancel, 45_000, async signal => {
  if (!/^\d{1,24}$/.test(id)) return
  const close = new AbortController()
  const read = accountRequests(session, AbortSignal.any([signal, close.signal]), 'recording')
  try {
    const document = parse('query TallyRecording($vodID: ID!) {' +
      ' currentUser { id } video(id: $vodID) { id }' +
      ' videoPlaybackAccessToken(id: $vodID, params: { platform: "web", playerBackend: "mediaplayer", playerType: "site" }) {' +
      ' authorization { isForbidden } signature value } }', { noLocation: true })
    const result = await read(frame => frame.evaluate(inDirectory, {
      document, variables: { vodID: id }, recording: id, write: false,
    }))
    signal.throwIfAborted()
    session.signal.throwIfAborted()
    if (typeof result === 'string' && result.startsWith('#EXTM3U\n#EXT-X-STREAM-INF:') && result.length <= 131072) return result
    if (result && typeof result === 'object' && 'denied' in result &&
      (result.denied === 'account' || result.denied === 'subscription')) return { denied: result.denied } as const
  } finally {
    close.abort()
  }
})
