/** The effect is opt-in. The player's tab owns these choices. */
export type AmbientOptions = {
  enabled: boolean
  area: 'around' | 'sides' | 'top-bottom' | 'full-page'
  fill: 'edge' | 'stretch' | 'average' | 'vivid'
  spread: number
}

/** The same starting area, color mapping and spread as FTube, initially switched off. */
export const ambientDefaults: AmbientOptions = { enabled: false, area: 'around', fill: 'edge', spread: 100 }

/** A single low-resolution read supplies both the softened backdrop and any bars inside the player. */
export const sampleWidth = 32
export const sampleHeight = 18

type Size = { width: number, height: number }
type Box = Size & { left: number, top: number }

// Ignore matching black bars encoded into both sides of the picture, never a shadow on just one side.
const crop = (frame: Uint8ClampedArray) => {
  let x = 6
  let y = 3
  for (let row = 0; row < sampleHeight && (x || y); row++) {
    for (let col = 0; col < sampleWidth; col++) {
      const i = (row * sampleWidth + col) * 4
      if (Math.max(frame[i]!, frame[i + 1]!, frame[i + 2]!) <= 28) continue
      x = Math.min(x, col, sampleWidth - col - 1)
      y = Math.min(y, row, sampleHeight - row - 1)
    }
  }
  return { x, y }
}

const limit = (t: number) => Math.min(1, Math.max(0, t))

/**
 * Paint a coarse light field into a reusable image. Blurring this small sample avoids a full-screen
 * blur pass. A contained picture can leave bars either side of the decoded image.
 */
export const paintAmbient = (frame: Uint8ClampedArray, output: Pick<ImageData, 'width' | 'height' | 'data'>,
  viewport: Size, player: Box, movie: Size, options: AmbientOptions, blend: number) => {
  const { area, fill } = options
  const page = area === 'full-page'
  const spread = Math.max(25, Math.min(200, options.spread)) / 100
  const side = (area === 'sides' ? 140 : area === 'top-bottom' ? 0 : 90) * spread
  const above = (area === 'sides' ? 0 : area === 'top-bottom' ? 90 : 68) * spread
  const below = (area === 'sides' ? 0 : area === 'top-bottom' ? 180 : 156) * spread
  const scale = Math.min(player.width / movie.width, player.height / movie.height)
  const width = movie.width * scale
  const height = movie.height * scale
  const image = { left: player.left + (player.width - width) / 2, top: player.top + (player.height - height) / 2, width, height }
  const source = fill !== 'stretch' ? image : page ? { left: 0, top: 0, ...viewport } : {
    left: player.left - side, top: player.top - above, width: player.width + 2 * side, height: player.height + above + below,
  }
  const { x, y } = crop(frame)
  const radius = Math.round(2 + spread)
  const saturation = fill === 'vivid' ? 2.2 : fill === 'average' ? 1 : 1.45
  const brightness = fill === 'vivid' ? 1.16 : 1
  const { data, width: cols, height: rows } = output
  const color = [0, 0, 0]

  const colorAt = (sx: number, sy: number, reach: number) => {
    let red = 0
    let green = 0
    let blue = 0
    let count = 0
    for (let v = Math.max(y, sy - reach); v <= Math.min(sampleHeight - 1 - y, sy + reach); v++) {
      for (let u = Math.max(x, sx - reach); u <= Math.min(sampleWidth - 1 - x, sx + reach); u++) {
        const i = (v * sampleWidth + u) * 4
        red += frame[i]!
        green += frame[i + 1]!
        blue += frame[i + 2]!
        count++
      }
    }
    const gray = (red * 0.21 + green * 0.72 + blue * 0.07) / count
    const base = gray * (1 - saturation) * brightness
    const factor = saturation * brightness / count
    color[0] = base + red * factor
    color[1] = base + green * factor
    color[2] = base + blue * factor
  }
  if (fill === 'average') colorAt(0, 0, sampleWidth)
  const stepX = viewport.width / cols
  const stepY = viewport.height / rows
  for (let row = 0; row < rows; row++) {
    const py = (row + 0.5) * stepY
    const dy = Math.max(player.top - py, py - player.top - player.height)
    const reach = py < player.top ? above : below
    const sy = y + Math.round(limit((py - source.top) / source.height) * (sampleHeight - 1 - 2 * y))
    let previous = -1
    for (let col = 0; col < cols; col++) {
      const px = (col + 0.5) * stepX
      const dx = Math.max(player.left - px, px - player.left - player.width)
      const offset = (row * cols + col) * 4
      const fade = page ? 1 : 1 - Math.max(dx > 0 ? dx / side : 0, dy > 0 ? dy / reach : 0)
      if (fade <= 0) {
        data[offset + 3] = 0
        continue
      }
      const sx = x + Math.round(limit((px - source.left) / source.width) * (sampleWidth - 1 - 2 * x))
      if (fill !== 'average' && previous !== sx) colorAt(sx, sy, radius)
      previous = sx
      for (let c = 0; c < 3; c++) data[offset + c] = data[offset + c]! * (1 - blend) + color[c]! * blend
      // Keep the brighter matte a full texel inside the video surface, clear of neighboring text.
      data[offset + 3] = dx < -stepX && dy < -stepY ? 178 : 54 * fade * fade * (3 - 2 * fade)
    }
  }
}
