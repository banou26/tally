import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RELEASE_MAX_BYTES } from '@fkn/package-manifest'
import { checkCatalog, listing } from './catalog.ts'

const checkSigned = process.argv.includes('--check-signed')
const read = name => readFileSync(name, 'utf8')
const rootPkg = JSON.parse(read('package.json'))
const { name, version, description, license, keywords, homepage, repository } = rootPkg
// Keep placeholder builds private even after registering the app. Only release versions are signed.
const registered = version !== '0.0.0'
if (registered && !rootPkg.fkn?.app) throw Error('Missing Tally app ID')
const network = Object.values(JSON.parse(read('src/origins.json'))).flat()
const { embed } = JSON.parse(read('public/.well-known/fkn.json'))
const html = read('dist/index.html')
const entry = html.match(/<script type="module"[^>]* src="\/(index-[\w-]+\.js)"/)?.[1]
if (!entry || !existsSync(join('dist', entry))) throw Error('Missing package entry')
if (/<script(?![^>]* src="\/)[^>]*>/.test(html)) throw Error('Package scripts must be local files')

const main = 'main.js'
const images = [listing.background, listing.cover, ...listing.screenshots]

if (!checkSigned) {
  rmSync('dist/fkn.json', { force: true })
  // FKN supplies the document. Install the same styles and mount point as the website before importing the app.
  const styles = Array.from(html.matchAll(/<link rel="stylesheet"[^>]* href="\/(assets\/[\w-]+\.css)"/g), match => match[1])
  if (!styles.length) throw Error('Missing package styles')
  writeFileSync(join('dist', main), `for (const path of ${JSON.stringify(styles)}) {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = new URL(path, import.meta.url).href
  document.head.append(link)
}
const root = document.createElement('div')
root.id = 'app'
document.body.append(root)
await import('./${entry}')
`)
  const icon = html.match(/<link rel="icon" href="\/(assets\/[\w-]+\.svg)"/)?.[1]
  if (!icon) throw Error('Missing app icon')
  const web = {
    name: 'Tally', short_name: 'Tally', background_color: '#0e0e10', theme_color: '#18181b',
    // FKN Desktop draws no SVG.
    icons: [
      { src: icon, type: 'image/svg+xml', sizes: 'any', purpose: 'any' },
      { src: 'icon.png', type: 'image/png', sizes: '512x512', purpose: 'any' },
    ],
  }
  writeFileSync('dist/app.webmanifest', JSON.stringify(web, null, 2) + '\n')
  // The website answers with the same picture at the address where FKN and browsers look first.
  copyFileSync('public/favicon.ico', 'dist/icon.png')
  copyFileSync('public/inter-license.txt', 'dist/inter-license.txt')
  copyFileSync('public/fft-license.txt', 'dist/fft-license.txt')
  copyFileSync('public/voice-license.txt', 'dist/voice-license.txt')
  copyFileSync('README.md', 'dist/README.md')
  copyFileSync('LICENSE', 'dist/LICENSE')
  mkdirSync('dist/store', { recursive: true })
  for (const path of images) copyFileSync(path, join('dist', path))
  // FKN only passes on the browser features a release lists, such as payment for Twitch's checkout.
  const fkn = {
    ...registered && { app: rootPkg.fkn.app, signed: true }, network, allow: rootPkg.fkn.allow, embed, url: homepage + '/', ...listing,
  }
  const manifest = {
    name, version, ...(registered ? {} : { private: true }), license, description, keywords, homepage, repository,
    type: 'module', main, fkn,
  }
  writeFileSync('dist/package.json', JSON.stringify(manifest, null, 2) + '\n')
}

const files = readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter(file => file.isFile()).map(file => join(file.parentPath, file.name).slice(5))
for (const file of files) {
  if (file === 'fkn.json') {
    if (!checkSigned) throw Error('Unexpected package file fkn.json')
    continue
  }
  if (!/\.(?:css|js|html|json|svg|woff2)$/.test(file) &&
    !/^assets\/dpdfnet-[\w-]{8}\.wasm$/.test(file) && file !== 'voice-license.txt' &&
    file !== 'inter-license.txt' && file !== 'fft-license.txt' && file !== 'app.webmanifest' && file !== 'icon.png' &&
    file !== 'README.md' && file !== 'LICENSE' && !images.includes(file)) {
    throw Error('Unexpected package file ' + file)
  }
}
for (const [, path] of html.matchAll(/(?:src|href)="\/([^"]+)"/g)) {
  if (!files.includes(path)) throw Error('Missing asset ' + path)
}
// Reserve space for metadata, the key list and signature on top of the exact file and MIME tables.
const contents = checkCatalog(new Map(files.map(path => [path, readFileSync(join('dist', path))])), { signed: checkSigned })
const estimate = 1_200 + Buffer.byteLength(JSON.stringify(contents))
const maxBytes = checkSigned || registered ? RELEASE_MAX_BYTES : 14_000
if (estimate > maxBytes) throw Error('Reduce the file count before signing')
const label = checkSigned ? 'Signed public package:' : registered ? 'Unsigned registered package:' : 'Private unsigned package:'
console.log(label, files.length, 'files, estimated manifest bytes:', estimate)
