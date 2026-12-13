import {
  AMBIENT_AREA_DEFAULT, AMBIENT_BARS_FILTER_DEFAULT, AMBIENT_BARS_FILTER_VIVID,
  AMBIENT_FILL_MODE_DEFAULT, AMBIENT_SPREAD_DEFAULT, createAmbientRenderer,
  type AmbientArea, type AmbientFillMode,
} from '@banou/media-player/ambient'

/** Tally keeps one set of ambient choices for the tab, including while the light is off. */
export type AmbientOptions = { enabled: boolean, area: AmbientArea, fill: AmbientFillMode, spread: number }

export const ambientDefaults: AmbientOptions = {
  enabled: false, area: AMBIENT_AREA_DEFAULT, fill: AMBIENT_FILL_MODE_DEFAULT, spread: AMBIENT_SPREAD_DEFAULT,
}

// Both layers must subscribe through the same renderer to share one frame read.
export const ambientRenderer = createAmbientRenderer()

export const ambientLayout = ({ area, spread, fill }: AmbientOptions) => ({
  glow: ambientRenderer.computeAmbientGlowVars(area, spread, fill),
  bars: area === 'full-page' ? undefined : fill === 'vivid' ? AMBIENT_BARS_FILTER_VIVID : AMBIENT_BARS_FILTER_DEFAULT,
})
