import { expect, test } from '@playwright/test'
import { LISTING_IMAGE_MAX_SIDE } from '@fkn/package-manifest'
import { existsSync, readFileSync } from 'node:fs'
import { serve } from './fixture'

test('the FKN app package is discoverable and includes decodable art without loading it at startup', async ({ page }) => {
  await serve(page, 'dist')
  const art: string[] = []
  page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/store/')) art.push(req.url()) })
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Tally home' })).toBeVisible()
  expect(art).toEqual([])
  await expect.poll(() => page.evaluate(async () => (await document.fonts.load('600 14px Inter')).length)).toBeGreaterThan(0)
  expect(readFileSync('dist/inter-license.txt', 'utf8')).toContain('SIL OPEN FONT LICENSE')
  expect(existsSync('dist/README.md')).toBe(true)
  expect(existsSync('dist/LICENSE')).toBe(true)
  const { fkn, license, version, keywords, private: unpublished } = JSON.parse(readFileSync('dist/package.json', 'utf8'))
  expect(keywords).toContain('fkn-type:app')
  expect(keywords).not.toContain('fkn-type:plugin')
  expect(license).toBe('MIT')
  if (fkn.app) {
    expect(unpublished).toBeUndefined()
    expect(fkn.signed).toBe(true)
    expect(version).not.toBe('0.0.0')
  } else {
    expect(unpublished).toBe(true)
    expect(version).toBe('0.0.0')
  }
  expect(fkn.embed).toEqual(JSON.parse(readFileSync('build/.well-known/fkn.json', 'utf8')).embed)
  const { icons } = JSON.parse(readFileSync('dist/app.webmanifest', 'utf8'))
  const sizes = await page.evaluate(async paths => {
    const dimensions = []
    for (const path of paths) {
      const image = new Image()
      image.src = '/' + path
      await image.decode()
      dimensions.push([image.naturalWidth, image.naturalHeight])
    }
    return dimensions
  }, [icons[0].src, fkn.background, fkn.cover, ...fkn.screenshots])
  const [icon, banner, cover, watch, activity, phone] = sizes
  expect(icon![0]).toBeGreaterThan(0)
  expect(banner).toEqual([2560, 826])
  expect(cover).toEqual([900, 1350])
  expect(watch).toEqual([3840, 2160])
  expect(activity).toEqual([3072, 1728])
  expect(phone).toEqual([1536, 3840])
  expect(Math.max(...sizes.flat())).toBeLessThanOrEqual(LISTING_IMAGE_MAX_SIDE)
})
