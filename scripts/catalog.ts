import {
  ALL_URLS, APP_ID, CONTENTS_FILE_MAX_BYTES, contentsOf, contentTypeOf, embedOf, fileDigestOf, isAppUrl,
  LISTING_IMAGE_MAX_BYTES, listingImageTypeOf, listingOf, nameRefusalOf, networkOf, RELEASE_MAX_BYTES,
} from '@fkn/package-manifest'
import { getPublicSuffix } from 'tldts'

export const listing = {
  background: 'store/background.webp',
  cover: 'store/cover.webp',
  screenshots: ['store/watch.webp', 'store/activity.webp', 'store/phone.webp'],
}

/** Export Tally’s rendered header mark as a square, standalone SVG for the browser and FKN. */
export const iconFromHeader = (svg: Element) => {
  const mark = svg.cloneNode(true) as SVGSVGElement
  mark.removeAttribute('aria-hidden')
  mark.setAttribute('width', '512')
  mark.setAttribute('height', '512')
  const primary = getComputedStyle(svg).getPropertyValue('--primary').trim()
  if (!primary) throw Error('Missing header theme color')
  return new XMLSerializer().serializeToString(mark).replaceAll('var(--primary)', primary) + '\n'
}

/** Exercise the same file, network and listing rules as FKN for private or registered public packages. */
export const checkCatalog = (files: ReadonlyMap<string, Uint8Array>, options: { signed?: boolean } = {}) => {
  const json = (path: string) => {
    const bytes = files.get(path)
    if (!bytes) throw Error('Missing ' + path)
    return JSON.parse(new TextDecoder().decode(bytes))
  }
  const { name, version, license, keywords, private: unpublished, fkn } = json('package.json')
  if (!Array.isArray(keywords) || !keywords.includes('fkn-type:app') || keywords.includes('fkn-type:plugin')) {
    throw Error('Expected the FKN app discovery keyword')
  }
  if (typeof license !== 'string' || !license.trim()) throw Error('Missing package license')
  if (!files.has('README.md') || !files.has('LICENSE')) throw Error('Missing package README or LICENSE')
  if (fkn?.app !== undefined) {
    if (unpublished === true) throw Error('Registered public package cannot set private: true')
    if (typeof fkn.app !== 'string' || !APP_ID.test(fkn.app)) throw Error('Invalid fkn.app identifier')
    if (fkn.signed !== true) throw Error('Registered package must declare fkn.signed: true')
    if (options.signed) {
      const release = files.get('fkn.json')
      if (!release || !release.byteLength || release.byteLength > RELEASE_MAX_BYTES) {
        throw Error('Missing or oversized fkn.json signed release manifest')
      }
    }
  } else if (unpublished !== true || fkn?.signed || options.signed || files.has('fkn.json')) {
    throw Error('Expected a private unsigned package')
  }
  if (!isAppUrl(fkn.url)) throw Error('Invalid app URL')
  const network = networkOf(fkn, host => getPublicSuffix(host, { allowPrivateDomains: true }) === host)
  const embed = embedOf(fkn)
  if (!embed || embed.problems.length || network.problems.length) {
    throw Error([...network.problems, ...(embed?.problems ?? [])].join('\n') || 'Missing embedding policy')
  }
  if (network.hosts.includes(ALL_URLS) || !network.hosts.length || network.hosts.length !== fkn.network.length) {
    throw Error('Expected explicit browser hosts')
  }

  const packed = Array.from(files).filter(([path]) => path !== 'fkn.json')
  const contents = contentsOf(name, version, packed.map(([path, bytes]) => {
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
