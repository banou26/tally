import { afterEach, expect, it, vi } from 'vite-plus/test'

const { platformFetch } = vi.hoisted(() => ({ platformFetch: vi.fn() }))

vi.mock('../../src/platform', () => ({ default: { fetch: platformFetch } }))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  platformFetch.mockReset()
})

const validPage = () => new Response('<script>var clientId="' + 'a'.repeat(30) + '"</script>')

const read = async (title: string) => {
  platformFetch.mockResolvedValueOnce(validPage())
  const { publicQuery } = await import('../../src/catalog')
  // A cross-origin response can expose the wire length without exposing Content-Encoding.
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data: { title } }), {
    headers: { 'content-length': '10' },
  }))
  return publicQuery<{ title: string }>('query TallyTest { title }', {}, new AbortController().signal)
}

it('reads decoded catalog JSON even if CORS only exposes its compressed length', async () => {
  await expect(read('Lake broadcast')).resolves.toEqual({ title: 'Lake broadcast' })
})

it('still bounds decoded catalog data independently of the wire length', async () => {
  await expect(read('x'.repeat(1024 * 1024))).rejects.toThrow('too large')
})

const sentId = (init?: RequestInit) => new Headers(init?.headers).get('client-id')

it('asks at once with the public ID of Twitch\u2019s website, without reading a page first', async () => {
  const ask = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ data: { ok: true } }))
  vi.stubGlobal('fetch', ask)
  const { publicQuery } = await import('../../src/catalog')
  await expect(publicQuery('query First { ok }', {}, new AbortController().signal)).resolves.toEqual({ ok: true })
  expect(ask).toHaveBeenCalledOnce()
  expect(ask.mock.calls[0]![1]).toMatchObject({ credentials: 'omit', redirect: 'error', method: 'POST' })
  expect(sentId(ask.mock.calls[0]![1])).toMatch(/^[a-z0-9]{30}$/)
  expect(platformFetch).not.toHaveBeenCalled()
})

it('reads the current ID from Twitch\u2019s desktop page once after a rejection, sharing it and retrying a transient failure', async () => {
  platformFetch.mockImplementation(async (address: string) => {
    const url = new URL(address)
    if (url.searchParams.get('no-mobile-redirect') !== 'true') {
      return { ok: false, status: 0, type: 'opaqueredirect', body: null } as unknown as Response
    }
    return platformFetch.mock.calls.length === 1 ? new Response(null, { status: 503 }) : validPage()
  })
  const current = 'a'.repeat(30)
  const ask = vi.fn(async (_url: string, init?: RequestInit) =>
    sentId(init) === current ? Response.json({ data: { ok: true } }) : new Response(null, { status: 400 }))
  vi.stubGlobal('fetch', ask)
  const { publicQuery } = await import('../../src/catalog')
  const { signal } = new AbortController()
  await expect(Promise.all([publicQuery('query First { ok }', {}, signal), publicQuery('query Second { ok }', {}, signal)]))
    .resolves.toEqual([{ ok: true }, { ok: true }])
  expect(platformFetch).toHaveBeenCalledTimes(2)
  expect(new URL(String(platformFetch.mock.calls[0]![0])).searchParams.get('no-mobile-redirect')).toBe('true')
  expect(new Headers((platformFetch.mock.calls[1]![1] as RequestInit)?.headers).has('X-Tally-Live-Second')).toBe(true)
  // The new ID stays in use. Nothing reads the page again.
  ask.mockClear()
  await publicQuery('query Third { ok }', {}, signal)
  expect(ask.mock.calls.map(([, init]) => sentId(init))).toEqual([current])
  expect(platformFetch).toHaveBeenCalledTimes(2)
})

it('a question Twitch rejects under its current ID fails without asking in a loop', async () => {
  const ask = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 400 }))
  vi.stubGlobal('fetch', ask)
  const { knownClient, publicQuery } = await import('../../src/catalog')
  const id = knownClient()!
  platformFetch.mockImplementation(async () => new Response('<script>var clientId="' + id + '"</script>'))
  await expect(publicQuery('query Broken { nope }', {}, new AbortController().signal)).rejects.toThrow('Directory unavailable.')
  expect(ask).toHaveBeenCalledOnce()
  expect(platformFetch).toHaveBeenCalledOnce()
  expect(knownClient()).toBe(id)
})

it('shows the search lists Twitch answered, says when one is missing and fails only when all are declined', async () => {
  platformFetch.mockImplementation(async () => validPage())
  const { catalog } = await import('../../src/catalog')
  const ask = vi.fn()
  const search = (data: object, query = 'lake') => {
    vi.stubGlobal('fetch', ask.mockImplementation(async () => Response.json({ data, errors: [{ message: 'failed integrity check' }] })))
    return catalog({ kind: 'search', query }, new AbortController().signal)
  }
  const none = { edges: [] }
  const searchUsers = { edges: [{ node: { login: 'lake' } }] }
  const all = { searchUsers, searchCategories: none, searchStreams: none, tagged: none }
  expect((await search(all)).limited).toBeUndefined()
  // Twitch finds nobody under a leading @, and a tag never has spaces.
  for (const [text, query, tag] of [['@lake', 'lake', 'lake'], ['No spoilers!', 'No spoilers!', 'Nospoilers'], ['日本 語', '日本 語', '日本語'], ['!!!', '!!!', '!!!'],
    // Twitch's own Drops tags in Thai and Arabic.
    ['ใช้Dropsได้', 'ใช้Dropsได้', 'ใช้Dropsได้'], ['تم・تمكين・Drops', 'تم・تمكين・Drops', 'تم・تمكين・Drops']] as const) {
    await search(all, text)
    expect(JSON.parse(ask.mock.lastCall![1].body).variables).toEqual({ query, tag })
  }
  await expect(search({ ...all, tagged: null })).resolves
    .toMatchObject({ limited: true, channels: [{ login: 'lake' }] })
  await expect(search({ searchUsers: null, searchCategories: null, searchStreams: null, tagged: null })).rejects.toThrow('Directory unavailable.')
  // The tag list is an ordinary listing. It answers even when Twitch closes every search, and has no people in it.
  const closed = await search({ searchUsers: null, searchCategories: null, searchStreams: null, tagged: none })
  expect(closed).toMatchObject({ limited: true, channels: [] })
  expect(closed.publicMatches).toBeUndefined()
})
