export type VirtualGridInput = {
  width: number
  height: number
  scrollTop: number
  total: number
  cellSize?: number
  rowHeight?: number
  gap?: number
  pad?: number
  overscan?: number
}

export type VirtualGridRange = {
  cols: number
  totalRows: number
  totalHeight: number
  startIndex: number
  endIndex: number
  offsetTop: number
}

/** Compute the visible slice and spacer geometry for a fixed-row virtualized grid. */
export const virtualGridRange = ({
  width,
  height,
  scrollTop,
  total,
  cellSize = 36,
  rowHeight = 36,
  gap = 3,
  pad = 4,
  overscan = 3,
}: VirtualGridInput): VirtualGridRange => {
  const usableWidth = Math.max(0, width - pad * 2)
  const cols = Math.max(1, Math.floor((usableWidth + gap) / (cellSize + gap)))
  const safeTotal = Math.max(0, Math.floor(total))
  const totalRows = Math.ceil(safeTotal / cols)
  const totalHeight = totalRows > 0 ? totalRows * rowHeight + (totalRows - 1) * gap : 0
  const rowStep = rowHeight + gap
  const clampedScroll = Math.max(0, scrollTop)
  const viewportHeight = Math.max(rowHeight, height)
  const startRow = totalRows === 0 ? 0 : Math.min(totalRows, Math.max(0, Math.floor(clampedScroll / rowStep) - overscan))
  const endRow = totalRows === 0 ? 0 : Math.min(totalRows, Math.ceil((clampedScroll + viewportHeight) / rowStep) + overscan)
  return {
    cols,
    totalRows,
    totalHeight,
    startIndex: Math.min(safeTotal, startRow * cols),
    endIndex: Math.min(safeTotal, endRow * cols),
    offsetTop: startRow * rowStep,
  }
}
