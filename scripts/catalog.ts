import {
  ALL_URLS, CONTENTS_FILE_MAX_BYTES, contentsOf, contentTypeOf, embedOf, fileDigestOf, isAppUrl,
  LISTING_IMAGE_MAX_BYTES, listingImageTypeOf, listingOf, nameRefusalOf, networkOf,
} from '@fkn/package-manifest'
import { getPublicSuffix } from 'tldts'

export const listing = {
  background: 'store/background.webp',
  cover: 'store/cover.webp',
  screenshots: ['store/watch.webp', 'store/phone.webp'],
}

/** Exercise the same file, network and listing rules as FKN without a key or a published identity. */
export const checkCatalog = (files: ReadonlyMap<string, Uint8Array>) => {
  const json = (path: string) => {
    const bytes = files.get(path)
    if (!bytes) throw Error('Missing ' + path)
    return JSON.parse(new TextDecoder().decode(bytes))
  }
  const { name, version, private: unpublished, fkn } = json('package.json')
  if (unpublished !== true || fkn.app || fkn.signed) throw Error('Expected a private unsigned package')
  if (!isAppUrl(fkn.url)) throw Error('Invalid app URL')
  const network = networkOf(fkn, host => getPublicSuffix(host, { allowPrivateDomains: true }) === host)
  const embed = embedOf(fkn)
  if (!embed || embed.problems.length || network.problems.length) {
    throw Error([...network.problems, ...(embed?.problems ?? [])].join('\n') || 'Missing embedding policy')
  }
  if (network.hosts.includes(ALL_URLS) || !network.hosts.length || network.hosts.length !== fkn.network.length) {
    throw Error('Expected explicit browser hosts')
  }

  const contents = contentsOf(name, version, Array.from(files, ([path, bytes]) => {
    if (bytes.length > CONTENTS_FILE_MAX_BYTES) throw Error('Oversize package file ' + path)
    return { path, type: contentTypeOf(path), digest: fileDigestOf(bytes) }
  }))
  if ('message' in contents) throw Error(contents.message)
  const { name: title, icons } = json('app.webmanifest')
  if (typeof title !== 'string' || nameRefusalOf(title) || !Array.isArray(icons) || !icons.some(icon =>
    icon?.purpose === 'any' && icon.type === 'image/svg+xml' && files.has(icon.src) && contentTypeOf(icon.src) === icon.type,
  )) throw Error('Missing app name or packaged icon')

  const { background, cover, screenshots, problems } = listingOf(fkn, contents)
  if (problems.length) throw Error(problems.join('\n'))
  if (!background || !cover || !screenshots.length) throw Error('Missing catalog art')
  for (const path of [background, cover, ...screenshots]) {
    const bytes = files.get(path)!
    if (bytes.length > LISTING_IMAGE_MAX_BYTES || listingImageTypeOf(path, bytes) !== 'image/webp') {
      throw Error('Expected a still WebP within the catalog size limit at ' + path)
    }
  }
  return contents
}
