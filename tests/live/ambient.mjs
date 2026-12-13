import { expect } from '@playwright/test'

/** Exercise the ambient entry against a real broadcast without saving frames or media addresses. */
export const checkAmbient = async (app, player, video, measure) => {
  const original = await video.elementHandle()
  const glow = app.locator('canvas.ambient-layer')
  const controls = player.getByRole('button', { name: 'Player settings', exact: true })
  const toggle = player.getByRole('checkbox', { name: 'Ambient mode', exact: true })
  const active = () => glow.evaluate(canvas => {
    const { width, height } = canvas
    const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data
    const painted = pixels.some((value, index) => index % 4 !== 3 && value > 0)
    return { width, height, painted, visible: getComputedStyle(canvas).visibility === 'visible' }
  }, undefined, { timeout: 2500 })
  await expect(glow).toHaveCount(0)
  await player.hover({ position: { x: 12, y: 12 } })
  await controls.click()
  await toggle.check()
  await expect(glow).toHaveCount(1)
  await expect.poll(active, { timeout: 6000 }).toMatchObject({ painted: true, visible: true })
  const around = await active()
  await expect(player.locator('.ambient-bars canvas')).toHaveCount(1)
  await player.getByLabel('Ambient area', { exact: true }).selectOption('full-page')
  await player.getByLabel('Ambient color', { exact: true }).selectOption('vivid')
  await player.getByLabel('Ambient spread', { exact: true }).fill('165')
  await expect(app.locator('.ambient-glow')).toHaveCSS('position', 'fixed')
  await expect(player.locator('.ambient-bars canvas')).toHaveCount(0)
  await expect.poll(active).toMatchObject({ painted: true, visible: true })
  const fullPage = await active()
  const start = await measure()
  await expect.poll(async () => (await measure()).frames).toBeGreaterThan(start.frames + 24)
  await toggle.uncheck()
  await expect(app.locator('.ambient-glow, .ambient-bars')).toHaveCount(0)
  expect(await original.evaluate(v => v.isConnected && !v.paused)).toBe(true)
  console.log('Ambient on the same playing video', { around, fullPage })
}
