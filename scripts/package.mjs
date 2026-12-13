import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkCatalog, listing } from './catalog.ts'

const read = name => readFileSync(name, 'utf8')
const { name, version, description, keywords, homepage, repository } = JSON.parse(read('package.json'))
const network = Object.values(JSON.parse(read('src/origins.json'))).flat()
const { embed } = JSON.parse(read('public/.well-known/fkn.json'))
const html = read('dist/index.html')
const entry = html.match(/<script type="module"[^>]* src="\/(index-[\w-]+\.js)"/)?.[1]
if (!entry || !existsSync(join('dist', entry))) throw Error('Missing package entry')
if (/<script(?![^>]* src="\/)[^>]*>/.test(html)) throw Error('Package scripts must be local files')

// FKN supplies the document. Install the same styles and mount point as the website before importing the app.
const styles = Array.from(html.matchAll(/<link rel="stylesheet"[^>]* href="\/(assets\/[\w-]+\.css)"/g), match => match[1])
if (!styles.length) throw Error('Missing package styles')
const main = 'main.js'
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
  icons: [{ src: icon, type: 'image/svg+xml', sizes: 'any', purpose: 'any' }],
}
writeFileSync('dist/app.webmanifest', JSON.stringify(web, null, 2) + '\n')
const images = [listing.background, listing.cover, ...listing.screenshots]
copyFileSync('public/inter-license.txt', 'dist/inter-license.txt')
mkdirSync('dist/store', { recursive: true })
for (const path of images) copyFileSync(path, join('dist', path))
const manifest = {
  name, version, private: true, description, keywords, homepage, repository, type: 'module', main,
  fkn: { network, embed, url: homepage + '/', ...listing },
}
writeFileSync('dist/package.json', JSON.stringify(manifest, null, 2) + '\n')

const files = readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter(file => file.isFile()).map(file => join(file.parentPath, file.name).slice(5))
for (const file of files) {
  if (!/\.(?:css|js|html|json|svg|woff2)$/.test(file) && file !== 'inter-license.txt' && file !== 'app.webmanifest' && !images.includes(file)) {
    throw Error('Unexpected package file ' + file)
  }
}
for (const [, path] of html.matchAll(/(?:src|href)="\/([^"]+)"/g)) {
  if (!files.includes(path)) throw Error('Missing asset ' + path)
}
// Reserve space for metadata, the key list and signature on top of the exact file and MIME tables.
const contents = checkCatalog(new Map(files.map(path => [path, readFileSync(join('dist', path))])))
const estimate = 1_200 + Buffer.byteLength(JSON.stringify(contents))
if (estimate > 14_000) throw Error('Reduce the file count before signing')
console.log('Private unsigned package:', files.length, 'files, estimated manifest bytes:', estimate)
