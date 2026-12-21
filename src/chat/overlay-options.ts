/** Shared labels for the editor and the allowlist used when reading saved preferences. */
export const textAnimations = {
  scroll: 'Scroll across', shake: 'Shake', pop: 'Pop in', bounce: 'Bounce', fade: 'Fade', none: 'Off',
}
export const emojiAnimations = {
  burst: 'Burst', shatter: 'Shatter', bounce: 'Bounce', scroll: 'Scroll across', fade: 'Fade', none: 'Off',
}
export const fonts = { system: 'Default sans', rounded: 'Rounded', mono: 'Monospace', serif: 'Serif', display: 'Display bold' }
export const positions = { top: 'Top', bottom: 'Bottom' }
export const alignments = { left: 'Left', center: 'Center', right: 'Right' }
export const durations = { auto: 'Automatic', manual: 'Manual' }
export const typeAnimations = { capsAnimation: 'ALL CAPS', questionAnimation: 'Questions', exclamationAnimation: 'Exclamations' }

type TextEffect = keyof typeof textAnimations
export type OverlayOptions = Record<keyof typeof typeAnimations, TextEffect> & {
  enabled: boolean
  slowModeMs: number
  maxWords: number | null
  hideViewerMentions: boolean
  hideBots: boolean
  hideBotReplies: boolean
  fontFamily: keyof typeof fonts
  fontSizePx: number
  opacity: number
  transparentBackground: boolean
  showBadges: boolean
  showAuthor: boolean
  displayTimeMode: keyof typeof durations
  displayTimeSec: number
  textAnimation: TextEffect
  emojiAnimation: keyof typeof emojiAnimations
  styleByType: boolean
  emojiOnlyEnlarged: boolean
  verticalPosition: keyof typeof positions
  heightPercent: number
  horizontalAlign: keyof typeof alignments
  keepClearOfSubtitles: boolean
}

/** Match FTube's reading preferences without sharing either app's stored data. */
export const overlayDefaults: OverlayOptions = {
  enabled: false, slowModeMs: 0, maxWords: null, hideViewerMentions: false, hideBots: false, hideBotReplies: false,
  fontFamily: 'system', fontSizePx: 28, opacity: 0.92, transparentBackground: false, showBadges: true, showAuthor: true,
  displayTimeMode: 'auto', displayTimeSec: 5, textAnimation: 'scroll', emojiAnimation: 'burst',
  styleByType: true, capsAnimation: 'pop', questionAnimation: 'bounce', exclamationAnimation: 'pop',
  emojiOnlyEnlarged: true, verticalPosition: 'top', heightPercent: 100, horizontalAlign: 'center', keepClearOfSubtitles: true,
}

const choice = <T extends string>(options: Record<T, string>, value: unknown, fallback: T): T =>
  typeof value === 'string' && Object.hasOwn(options, value) ? value as T : fallback

const bounded = (value: unknown, min: number, max: number, fallback: number, scale = 1) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.max(min, Math.min(max, value)) * scale) / scale : fallback

/** Only known settings can enter layout or storage. The sample preview is local to its dialog. */
export const overlayOptions = (input: unknown): OverlayOptions => {
  const d = overlayDefaults
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ...d }
  const v = input as Record<string, unknown>
  const flag = (key: keyof OverlayOptions) => typeof v[key] === 'boolean' ? v[key] : Boolean(d[key])
  return {
    enabled: flag('enabled'),
    slowModeMs: bounded(v.slowModeMs, 0, 5000, d.slowModeMs),
    maxWords: typeof v.maxWords === 'number' && v.maxWords >= 1 ? bounded(v.maxWords, 1, 200, 0) || null : null,
    hideViewerMentions: flag('hideViewerMentions'), hideBots: flag('hideBots'), hideBotReplies: flag('hideBotReplies'),
    fontFamily: choice(fonts, v.fontFamily, d.fontFamily),
    fontSizePx: bounded(v.fontSizePx, 16, 56, d.fontSizePx),
    opacity: bounded(v.opacity, 0.2, 1, d.opacity, 100),
    transparentBackground: flag('transparentBackground'),
    // Respect the old choice to hide the icon next to a username.
    showBadges: typeof v.showBadges === 'boolean' ? v.showBadges : v.showAvatar !== false,
    showAuthor: flag('showAuthor'),
    displayTimeMode: choice(durations, v.displayTimeMode, d.displayTimeMode),
    displayTimeSec: bounded(v.displayTimeSec, 2, 15, d.displayTimeSec),
    textAnimation: choice(textAnimations, v.textAnimation, d.textAnimation),
    emojiAnimation: choice(emojiAnimations, v.emojiAnimation, d.emojiAnimation),
    styleByType: flag('styleByType'), emojiOnlyEnlarged: flag('emojiOnlyEnlarged'),
    capsAnimation: choice(textAnimations, v.capsAnimation, d.capsAnimation),
    questionAnimation: choice(textAnimations, v.questionAnimation, d.questionAnimation),
    exclamationAnimation: choice(textAnimations, v.exclamationAnimation, d.exclamationAnimation),
    verticalPosition: choice(positions, v.verticalPosition, d.verticalPosition),
    heightPercent: bounded(v.heightPercent, 10, 100, d.heightPercent),
    horizontalAlign: choice(alignments, v.horizontalAlign, d.horizontalAlign),
    keepClearOfSubtitles: flag('keepClearOfSubtitles'),
  }
}
