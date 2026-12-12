import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { checkCatalog, listing } from '../../scripts/catalog'
import origins from '../../src/origins.json'

const app = {
  name: '@banou/tally', version: '0.0.0', private: true,
  fkn: { url: 'https://tally.fkn.app/', network: Object.values(origins).flat(), embed: ['*'], ...listing },
}
const icon = { src: 'assets/mark.svg', type: 'image/svg+xml', sizes: 'any', purpose: 'any' }
const files = () => new Map([
  ['package.json', Buffer.from(JSON.stringify(app))],
  ['app.webmanifest', Buffer.from(JSON.stringify({ name: 'Tally', icons: [icon] }))],
  [icon.src, readFileSync('src/favicon.svg')],
  ...[listing.background, listing.cover, ...listing.screenshots].map(path => [path, readFileSync(path)] as const),
])

test('Tally catalog uses FKN file digests, MIME types and the declared store art', () => {
  const packageFiles = files()
  const contents = checkCatalog(packageFiles)
  expect(Object.keys(contents.files)).toHaveLength(packageFiles.size)
  expect(contents.types?.['app.webmanifest']).toBe('application/manifest+json')
  expect(contents.types?.[icon.src]).toBe('image/svg+xml')
  expect(contents.types?.[listing.cover]).toBe('image/webp')
  expect(contents.files[listing.cover]).not.toEqual(contents.files[listing.background])
})

test('the package needs a local icon, its screenshots and a private manifest', () => {
  for (const file of [icon.src, 'app.webmanifest', listing.cover, ...listing.screenshots]) {
    const incomplete = files()
    incomplete.delete(file)
    expect(() => checkCatalog(incomplete)).toThrow()
  }
  const invalid = files()
  invalid.set('app.webmanifest', Buffer.from(JSON.stringify({ name: 'Tally', icons: [{ ...icon, purpose: 'maskable' }] })))
  expect(() => checkCatalog(invalid)).toThrow(/icon/i)
  invalid.set('package.json', Buffer.from(JSON.stringify({ ...app, private: false })))
  expect(() => checkCatalog(invalid)).toThrow(/private/i)
})

test('a store image must be still, fit in the listing and match the declared type', () => {
  const animated = Buffer.alloc(42)
  animated.write('RIFF')
  animated.write('WEBPVP8X', 8)
  animated[20] = 2
  for (const bytes of [animated, Buffer.from('<svg/>'), Buffer.alloc(1_048_577)]) {
    const invalid = files()
    invalid.set(listing.cover, bytes)
    expect(() => checkCatalog(invalid)).toThrow(/cover.webp/)
  }
})

test('the package refuses invalid hosts, unrestricted access and invalid embedding rules', () => {
  for (const value of [
    { network: ['<all_urls>'] }, { network: ['*.com'] }, { network: ['*.github.io'] }, { network: ['bad path'] },
    { network: ['fkn.dev'] }, { network: ['example.com', 'example.com'] }, { embed: ['not an id'] },
    { url: 'http://example.org' }, { screenshots: [listing.cover, listing.cover] },
  ]) {
    const invalid = files()
    invalid.set('package.json', Buffer.from(JSON.stringify({ ...app, fkn: { ...app.fkn, ...value } })))
    expect(() => checkCatalog(invalid)).toThrow()
  }
})
