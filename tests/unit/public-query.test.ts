import { afterEach, expect, it, vi } from 'vite-plus/test'
import { publicQuery } from '../../src/catalog'

vi.mock('../../src/platform', () => ({
  default: { fetch: async () => new Response('<script>var clientId="' + 'a'.repeat(30) + '"</script>') },
}))
afterEach(() => vi.unstubAllGlobals())

const read = (title: string) => {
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
