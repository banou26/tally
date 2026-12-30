import { createRequire } from 'node:module'
import { expect, it } from 'vite-plus/test'

it('Tally and the player share the fullscreen and picture-in-picture state of the same video', () => {
  const app = createRequire(import.meta.url)
  const player = createRequire(app.resolve('@banou/media-player/package.json'))
  for (const helper of ['@banou/ponyfill/fullscreen', '@banou/ponyfill/media-element']) {
    expect(player.resolve(helper)).toBe(app.resolve(helper))
  }
})
