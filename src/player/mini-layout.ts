/** x and y are fractions of the available travel, independent of screen size. */
export type DockLayout = { width: number, x: number, y: number }
export type DockSpace = { width: number, height: number, header: number }
export type DockRect = { width: number, height: number, left: number, top: number }
export const edges = ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left'] as const
export type DockEdge = typeof edges[number]

export const defaultDock: DockLayout = { width: 400, x: 1, y: 1 }
const margin = 16
const footer = 76
const ratio = 9 / 16
const minWidth = 280
const maxWidth = 1200
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))
const height = (width: number) => Math.round(width * ratio) + footer

/** Accept only a numeric size and position. Never store what was playing. */
export const dockPreference = (value: unknown): DockLayout | undefined => {
  if (!value || typeof value !== 'object') return
  const { width, x, y } = value as Partial<DockLayout>
  if (typeof width !== 'number' || typeof x !== 'number' || typeof y !== 'number' ||
    ![width, x, y].every(Number.isFinite)) return
  const next = { width: Math.round(clamp(width, minWidth, maxWidth)), x: clamp(x, 0, 1), y: clamp(y, 0, 1) }
  if (next.width !== defaultDock.width || next.x !== 1 || next.y !== 1) return next
}

/** Keep the entire card below the live header and inside the viewport, even at high zoom. */
export const dockBounds = ({ width, height, header }: DockSpace) => {
  const top = Math.ceil(header) + margin
  const right = width - margin
  const bottom = height - margin
  const max = Math.max(1, Math.floor(Math.min(maxWidth, right - margin, (bottom - top - footer) / ratio)))
  return { left: margin, top, right, bottom, max, min: Math.min(minWidth, max) }
}
type Bounds = ReturnType<typeof dockBounds>

/** Temporarily constrain a preferred size without overwriting it on a smaller screen. */
export const dockRect = (layout: DockLayout, bounds: Bounds): DockRect => {
  const width = clamp(layout.width, bounds.min, bounds.max)
  const h = height(width)
  return {
    width, height: h,
    left: bounds.left + Math.round((bounds.right - width - bounds.left) * layout.x),
    top: bounds.top + Math.round((bounds.bottom - h - bounds.top) * layout.y),
  }
}

const fraction = (delta: number, travel: number, previous: number) => travel > 0 ? clamp(delta / travel, 0, 1) : previous

/** Derive each frame from the original press, so hitting a limit never accumulates rounding error. */
export const dragDock = (layout: DockLayout, bounds: Bounds, action: DockEdge | 'move', dx: number, dy: number): DockLayout => {
  const start = dockRect(layout, bounds)
  let { width, height: h, left, top } = start
  if (action === 'move') {
    left += dx
    top += dy
  } else {
    const west = action.includes('left')
    const north = action.includes('top')
    const horizontal = west || action.includes('right')
    const vertical = north || action.includes('bottom')
    const fromRight = west || !horizontal && north
    const fromBottom = north || !vertical && west
    const anchorX = fromRight ? start.left + width : start.left
    const anchorY = fromBottom ? start.top + h : start.top
    const roomX = fromRight ? anchorX - bounds.left : bounds.right - anchorX
    const roomY = fromBottom ? anchorY - bounds.top : bounds.bottom - anchorY
    // Project corner motion onto the picture diagonal. A side changes only
    // the corresponding dimension, with the other following the aspect ratio.
    const across = west ? -dx : dx
    const down = north ? -dy : dy
    const delta = !vertical ? across : !horizontal ? down / ratio : (across + down * ratio) / (1 + ratio * ratio)
    // height() rounds to the closest pixel. Allow that same rounding when
    // converting the available height back to a width at a fixed anchor.
    const limit = Math.min(bounds.max, roomX, Math.ceil((roomY - footer + .5) / ratio) - 1)
    width = clamp(Math.round(start.width + delta), bounds.min, limit)
    h = height(width)
    if (fromRight) left = anchorX - width
    if (fromBottom) top = anchorY - h
  }
  return {
    width: action === 'move' ? layout.width : width,
    x: fraction(left - bounds.left, bounds.right - width - bounds.left, layout.x),
    y: fraction(top - bounds.top, bounds.bottom - h - bounds.top, layout.y),
  }
}
