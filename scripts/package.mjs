import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const read = name => readFileSync(name, 'utf8')
const { name, version, description, keywords, homepage, repository } = JSON.parse(read('package.json'))
const network = Object.values(JSON.parse(read('src/origins.json'))).flat()
const { embed } = JSON.parse(read('public/.well-known/fkn.json'))
const html = read('dist/index.html')
const main = html.match(/<script type="module"[^>]* src="\/(index-[\w-]+\.js)"/)?.[1]
if (!main || !existsSync(join('dist', main))) throw Error('Missing package entry')
if (network.length > 128 || network.length !== new Set(network).size) throw Error('Invalid network list')
if (/<script(?![^>]* src="\/)[^>]*>/.test(html)) throw Error('Package scripts must be local files')
const manifest = { name, version, private: true, description, keywords, homepage, repository, type: 'module', main, fkn: { network, embed, url: homepage + '/' } }
writeFileSync('dist/package.json', JSON.stringify(manifest, null, 2) + '\n')

const files = readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter(file => file.isFile()).map(file => join(file.parentPath, file.name).slice(5))
for (const file of files) {
  if (!/\.(?:css|js|html|json|svg)$/.test(file) || file.endsWith('fkn.json')) throw Error('Unexpected package file ' + file)
}
for (const [, path] of html.matchAll(/(?:src|href)="\/([^"]+)"/g)) {
  if (!files.includes(path)) throw Error('Missing asset ' + path)
}
// Allow for both path tables, digests, MIME types, key list and signature before real signing.
const estimate = 1_200 + files.reduce((bytes, path) => bytes + 2 * Buffer.byteLength(JSON.stringify(path)) + 90, 0)
if (estimate > 14_000) throw Error('Reduce the file count before signing')
console.log('Private unsigned package:', files.length, 'files, estimated manifest bytes:', estimate)
