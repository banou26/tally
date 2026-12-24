import { expect, test } from '@playwright/test'
import { LISTING_IMAGE_MAX_SIDE } from '@fkn/package-manifest'
import { existsSync, readFileSync } from 'node:fs'
import { iconFromHeader } from '../../scripts/catalog'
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

test('the packaged app icon, banner and cover use the header logo', async ({ page }) => {
  await serve(page, 'dist')
  await page.goto('/')
  const { icons } = JSON.parse(readFileSync('dist/app.webmanifest', 'utf8'))
  const { fkn } = JSON.parse(readFileSync('dist/package.json', 'utf8'))
  expect(icons[1]).toMatchObject({ type: 'image/png', sizes: '512x512' })
  expect(readFileSync('build/favicon.ico').equals(readFileSync('dist/' + icons[1].src))).toBe(true)
  const logo = await page.getByRole('link', { name: 'Tally home' }).locator('svg').evaluate(iconFromHeader)
  expect(readFileSync('dist/' + icons[0].src, 'utf8')).toBe(logo)
  const results = await page.evaluate(async ({ icon, png, banner, cover }) => {
    const read = async (src: string, size: number, x = 0, y = 0) => {
      const image = new Image()
      image.src = src
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const ctx = canvas.getContext('2d')!
      if (x || y) ctx.drawImage(image, -x, -y)
      else ctx.drawImage(image, 0, 0, size, size)
      return ctx.getImageData(0, 0, size, size).data
    }
    const compare = async (path: string, size: number, x = 0, y = 0) => {
      const expected = await read('/' + icon, size)
      const actual = await read('/' + path, size, x, y)
      let compared = 0
      let matched = 0
      for (let i = 0; i < expected.length; i += 4) {
        // The landscape shows through the transparent part of the logo.
        if (expected[i + 3] !== 255) continue
        compared++
        if ([0, 1, 2].every(c => Math.abs(actual[i + c]! - expected[i + c]!) < 35)) matched++
      }
      return matched / compared
    }
    return {
      png: await compare(png, 512),
      banner: await compare(banner, 222, 1169, 302),
      cover: await compare(cover, 226, 337, 689),
    }
  }, { icon: icons[0].src, png: icons[1].src, banner: fkn.background, cover: fkn.cover })
  expect(results.png).toBe(1)
  expect(results.banner).toBeGreaterThan(0.9)
  expect(results.cover).toBeGreaterThan(0.9)
})
