import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { checkCatalog, listing } from '../../scripts/catalog'
import origins from '../../src/origins.json'

const app = {
  name: '@banou/tally', version: '0.0.0', private: true, license: 'MIT', keywords: ['fkn-type:app'],
  fkn: { url: 'https://tally.fkn.app/', network: Object.values(origins).flat(), embed: ['*'], ...listing },
}
const appId = 'fkn:app:1' + 'a'.repeat(52)
const icon = { src: 'assets/mark.svg', type: 'image/svg+xml', sizes: 'any', purpose: 'any' }
const files = () => new Map([
  ['package.json', Buffer.from(JSON.stringify(app))],
  ['app.webmanifest', Buffer.from(JSON.stringify({ name: 'Tally', icons: [icon] }))],
  ['README.md', readFileSync('README.md')],
  ['LICENSE', readFileSync('LICENSE')],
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

test('only the app discovery tag belongs in the catalog', () => {
  for (const keywords of [[], ['fkn'], ['fkn-type-app'], ['fkn-type:app', 'fkn-type:plugin']]) {
    const invalid = files()
    invalid.set('package.json', Buffer.from(JSON.stringify({ ...app, keywords })))
    expect(() => checkCatalog(invalid)).toThrow(/discovery keyword/)
  }
})

test('the package needs a local icon, its screenshots and a private manifest', () => {
  for (const file of [icon.src, 'app.webmanifest', listing.cover, ...listing.screenshots]) {
    const incomplete = files()
    incomplete.delete(file)
    expect(() => checkCatalog(incomplete)).toThrow()
  }
  const invalid = files()
  const png = { ...icon, src: 'icon.png', type: 'image/png' }
  for (const icons of [[], [{ ...icon, purpose: 'maskable' }], [icon, png]]) {
    invalid.set('app.webmanifest', Buffer.from(JSON.stringify({ name: 'Tally', icons })))
    expect(() => checkCatalog(invalid)).toThrow(/icon/i)
  }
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

test('registered public manifests validate app identity and require fkn.json when signed', () => {
  const registered = files()
  registered.set('package.json', Buffer.from(JSON.stringify({
    name: app.name, version: '0.1.0', license: 'MIT', keywords: app.keywords,
    fkn: { ...app.fkn, app: appId, signed: true },
  })))
  const unsigned = checkCatalog(registered)
  expect(unsigned.files['fkn.json']).toBeUndefined()
  expect(() => checkCatalog(registered, { signed: true })).toThrow(/fkn\.json/i)

  const signed = new Map(registered)
  signed.set('fkn.json', Buffer.from('{"v":0}'))
  const contents = checkCatalog(signed, { signed: true })
  expect(contents.files['fkn.json']).toBeUndefined()
  expect(contents.files['README.md']).toBeTypeOf('string')
  expect(contents.files['LICENSE']).toBeTypeOf('string')

  const badPrivate = new Map(registered)
  badPrivate.set('package.json', Buffer.from(JSON.stringify({
    ...app, version: '0.1.0', fkn: { ...app.fkn, app: appId, signed: true },
  })))
  expect(() => checkCatalog(badPrivate)).toThrow(/private/i)

  const badApp = new Map(registered)
  badApp.set('package.json', Buffer.from(JSON.stringify({
    name: app.name, version: '0.1.0', license: 'MIT', keywords: app.keywords,
    fkn: { ...app.fkn, app: 'fkn:app:invalid', signed: true },
  })))
  expect(() => checkCatalog(badApp)).toThrow(/app identifier/i)
})
