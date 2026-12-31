export type PipMode = 'window' | 'burn-in' | 'direct'

export const CORS_IMAGE_ORIGINS = new Set([
  'https://static-cdn.jtvnw.net',
  'https://cdn.7tv.app',
  'https://cdn.frankerfacez.com',
])

export const isCorsImageOrigin = (url: string): boolean => {
  const parsed = URL.parse(url)
  return !!parsed && CORS_IMAGE_ORIGINS.has(parsed.origin)
}

type PipEnv = {
  canComposite: boolean
  canOpenWindow: boolean
  isGecko: boolean
  isAppleTouch: boolean
}

const readPipEnv = (): PipEnv => {
  const hasDoc = typeof document !== 'undefined'
  const hasVideo = typeof HTMLVideoElement !== 'undefined'
  const hasCanvas = typeof HTMLCanvasElement !== 'undefined'
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
  return {
    canComposite: hasCanvas && 'captureStream' in HTMLCanvasElement.prototype,
    canOpenWindow: hasDoc && hasVideo &&
      typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function' &&
      !!document.pictureInPictureEnabled,
    isGecko: hasVideo && 'mozCaptureStream' in HTMLVideoElement.prototype,
    isAppleTouch: coarse && /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|CriOS|FxiOS/i.test(ua),
  }
}

/** Choose native PiP strategy: composited window (desktop Chromium), burn-in (Firefox), or direct (iOS WebKit). */
export const detectPipMode = (env: PipEnv = readPipEnv()): PipMode | null => {
  if (env.isAppleTouch) return env.canOpenWindow ? 'direct' : null
  if (env.canOpenWindow && env.canComposite) return 'window'
  if (!env.canOpenWindow && env.isGecko && env.canComposite) return 'burn-in'
  if (env.canOpenWindow) return 'direct'
  return null
}

/** Keep composite resolution stable across same-aspect handoffs such as a 1080p stream to a 480p break preview. */
export const computeCompositeSize = (
  video: { videoWidth: number, videoHeight: number },
  maxWidth: number,
  previous?: { width: number, height: number },
): { width: number, height: number } => {
  if (!video.videoWidth || !video.videoHeight) {
    if (previous && previous.width > 0 && previous.height > 0) return previous
    const width = Math.min(1280, maxWidth)
    return { width, height: Math.round(width * 9 / 16) }
  }
  const width = Math.min(video.videoWidth, maxWidth)
  const height = Math.max(1, Math.round(width * video.videoHeight / video.videoWidth))
  if (previous && previous.width > 0 && previous.height > 0) {
    const sameAspect = Math.abs((video.videoWidth / video.videoHeight) - (previous.width / previous.height)) < 0.02
    if (sameAspect && width <= previous.width) return previous
  }
  return { width, height }
}

let probeCanvas: HTMLCanvasElement | undefined
let probeContext: CanvasRenderingContext2D | null | undefined
const imageSafety = new WeakMap<HTMLImageElement, { src: string, ok: boolean }>()

/** Verify an image can be read into a canvas without tainting the live PiP stream. */
export const isSafeCanvasImage = (
  img: HTMLImageElement,
  pageOrigin = typeof location !== 'undefined' ? location.origin : '',
): boolean => {
  if (!img.complete || !img.naturalWidth || !img.naturalHeight) return false
  const src = img.currentSrc || img.src
  if (!src) return false
  const cached = imageSafety.get(img)
  if (cached && cached.src === src) return cached.ok
  const scheme = src.slice(0, 5)
  let ok = scheme === 'data:' || scheme === 'blob:'
  if (!ok) {
    const parsed = URL.parse(src, pageOrigin || undefined)
    if (parsed && parsed.origin === pageOrigin) ok = true
    else if (img.crossOrigin === 'anonymous') ok = true
  }
  if (ok && typeof document !== 'undefined') {
    try {
      probeCanvas ??= Object.assign(document.createElement('canvas'), { width: 1, height: 1 })
      if (probeContext === undefined) probeContext = probeCanvas.getContext('2d', { willReadFrequently: true })
      if (probeContext) {
        probeContext.clearRect(0, 0, 1, 1)
        probeContext.drawImage(img, 0, 0, 1, 1)
        probeContext.getImageData(0, 0, 1, 1)
      }
    } catch {
      ok = false
    }
  }
  imageSafety.set(img, { src, ok })
  return ok
}

const isTransparent = (color: string) =>
  !color || color === 'transparent' || /^rgba?\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(color)

const roundRectPath = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius)
    return
  }
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
}

const drawTextContent = (
  ctx: CanvasRenderingContext2D,
  node: Text,
  overlayRect: DOMRect,
  scaleX: number,
  scaleY: number,
  font: string,
  color: string,
  fallbackRect?: DOMRect,
) => {
  const text = node.data
  if (!text || !text.trim()) return
  ctx.font = font
  ctx.fillStyle = color
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const parent = node.parentElement
  if (parent && typeof node.ownerDocument?.createRange === 'function') {
    const range = node.ownerDocument.createRange()
    range.selectNodeContents(node)
    const rects = range.getClientRects()
    if (rects.length === 1) {
      const r = rects[0]!
      if (r.width > 0 && r.height > 0) {
        ctx.fillText(text, (r.left - overlayRect.left) * scaleX, (r.top - overlayRect.top + r.height / 2) * scaleY)
        return
      }
    } else if (rects.length > 1) {
      let lineStart = 0
      let lineTop = Infinity
      let lineRect: DOMRect | undefined
      const flush = (end: number) => {
        if (!lineRect) return
        const slice = text.slice(lineStart, end)
        if (slice.trim()) {
          ctx.fillText(slice, (lineRect.left - overlayRect.left) * scaleX, (lineRect.top - overlayRect.top + lineRect.height / 2) * scaleY)
        }
      }
      for (let i = 0; i < text.length; i++) {
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        const r = range.getClientRects()[0]
        if (!r || r.width <= 0 || r.height <= 0) continue
        if (lineRect && r.top - lineTop > r.height / 2) {
          flush(i)
          lineStart = i
          lineRect = r
          lineTop = r.top
        } else if (!lineRect) {
          lineRect = r
          lineTop = r.top
        }
      }
      flush(text.length)
      return
    }
  }
  if (fallbackRect && fallbackRect.width > 0 && fallbackRect.height > 0) {
    ctx.fillText(text, (fallbackRect.left - overlayRect.left) * scaleX, (fallbackRect.top - overlayRect.top + fallbackRect.height / 2) * scaleY)
  }
}

const fontFor = (style: CSSStyleDeclaration, scale: number) => {
  const size = Math.max(8, (parseFloat(style.fontSize || '16') || 16) * scale)
  const weight = style.fontWeight || '600'
  const family = style.fontFamily || 'sans-serif'
  return `${weight} ${size.toFixed(1)}px ${family}`
}

const drawNode = (
  ctx: CanvasRenderingContext2D,
  node: Node,
  overlayRect: DOMRect,
  scaleX: number,
  scaleY: number,
  scale: number,
  safeImage: (img: HTMLImageElement) => boolean,
) => {
  if (node.nodeType === Node.TEXT_NODE) {
    const parent = node.parentElement
    if (!parent) return
    const style = getComputedStyle(parent)
    drawTextContent(ctx, node as Text, overlayRect, scaleX, scaleY, fontFor(style, scale), style.color || '#fff', parent.getBoundingClientRect())
    return
  }
  if (!(node instanceof Element)) return
  if (node.tagName === 'IMG') {
    const img = node as HTMLImageElement
    const r = img.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return
    const x = (r.left - overlayRect.left) * scaleX
    const y = (r.top - overlayRect.top) * scaleY
    const w = r.width * scaleX
    const h = r.height * scaleY
    if (safeImage(img)) {
      ctx.drawImage(img, x, y, w, h)
    } else if (img.alt) {
      const style = getComputedStyle(img.parentElement ?? img)
      ctx.font = fontFor(style, scale)
      ctx.fillStyle = style.color || '#fff'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillText(img.alt, x, y + h / 2, Math.max(w, 1))
    }
    return
  }
  if (node instanceof HTMLElement && node.matches('.screen-badges .chat-badge') && node.tagName !== 'IMG') {
    const r = node.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) {
      const style = getComputedStyle(node)
      ctx.save()
      ctx.fillStyle = style.backgroundColor || '#53535f'
      roundRectPath(ctx, (r.left - overlayRect.left) * scaleX, (r.top - overlayRect.top) * scaleY, r.width * scaleX, r.height * scaleY, Math.max(2, 2 * scale))
      ctx.fill()
      ctx.restore()
    }
    return
  }
  for (const child of node.childNodes) drawNode(ctx, child, overlayRect, scaleX, scaleY, scale, safeImage)
}

/** Paint live `.over-screen` chat messages into the PiP composite canvas using CORS-safe images only. */
export const drawOverScreen = (
  ctx: CanvasRenderingContext2D,
  composite: { width: number, height: number },
  stage: HTMLElement,
  options: { isSafeImage?: (img: HTMLImageElement) => boolean } = {},
) => {
  const safeImage = options.isSafeImage ?? isSafeCanvasImage
  const overlays = stage.querySelectorAll<HTMLElement>(':scope > .over-screen')
  for (const overlay of overlays) {
    const overlayRect = overlay.getBoundingClientRect()
    if (overlayRect.width <= 0 || overlayRect.height <= 0) continue
    const scaleX = composite.width / overlayRect.width
    const scaleY = composite.height / overlayRect.height
    const scale = Math.min(scaleX, scaleY)
    const transparent = overlay.hasAttribute('data-transparent')
    const messages = overlay.querySelectorAll<HTMLElement>('.screen-message')
    for (const msg of messages) {
      // MessageStage marks overflowed lanes inline as hidden; parent visibility may also be hidden during PiP.
      if (msg.style.visibility === 'hidden') continue
      const style = getComputedStyle(msg)
      const alpha = parseFloat(style.opacity || '1')
      if (!Number.isFinite(alpha) || alpha <= 0.01) continue
      const r = msg.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) continue
      const x = (r.left - overlayRect.left) * scaleX
      const y = (r.top - overlayRect.top) * scaleY
      const w = r.width * scaleX
      const h = r.height * scaleY
      if (x + w < 0 || y + h < 0 || x > composite.width || y > composite.height) continue
      ctx.save()
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha))
      ctx.beginPath()
      ctx.rect(0, 0, composite.width, composite.height)
      ctx.clip()
      if (!transparent && !isTransparent(style.backgroundColor)) {
        const radius = (parseFloat(style.borderRadius || '0') || 0) * scale
        ctx.fillStyle = style.backgroundColor
        roundRectPath(ctx, x, y, w, h, radius)
        ctx.fill()
      }
      ctx.shadowColor = 'rgba(0, 0, 0, 0.9)'
      ctx.shadowBlur = Math.max(1, 3 * scale)
      for (const child of msg.childNodes) drawNode(ctx, child, overlayRect, scaleX, scaleY, scale, safeImage)
      ctx.restore()
    }
  }
}

/** Paint active WebVTT/in-band caption cues onto the PiP composite canvas when captions are showing. */
export const drawCaptions = (
  ctx: CanvasRenderingContext2D,
  composite: { width: number, height: number },
  video: HTMLVideoElement,
) => {
  const tracks = video.textTracks
  if (!tracks) return
  const lines: string[] = []
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i]
    if (!track || (track.kind !== 'captions' && track.kind !== 'subtitles') || track.mode !== 'showing') continue
    const cues = track.activeCues
    if (!cues) continue
    for (let j = 0; j < cues.length; j++) {
      const cue = cues[j] as { text?: unknown } | null
      if (!cue || typeof cue.text !== 'string') continue
      const cleaned = cue.text.replace(/<[^>]*>/g, '').trim()
      if (!cleaned) continue
      for (const line of cleaned.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed) lines.push(trimmed)
      }
    }
  }
  if (!lines.length) return
  const fontSize = Math.max(14, Math.round(composite.height * 0.045))
  const padX = Math.round(fontSize * 0.5)
  const padY = Math.round(fontSize * 0.2)
  const lineHeight = Math.round(fontSize * 1.3)
  const bottom = composite.height - Math.max(16, Math.round(composite.height * 0.06))
  ctx.save()
  ctx.font = `600 ${fontSize}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const startY = bottom - (lines.length - 1) * lineHeight - lineHeight / 2
  lines.forEach((line, index) => {
    const y = startY + index * lineHeight
    const width = Math.min(composite.width - 24, ctx.measureText(line).width + padX * 2)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.78)'
    roundRectPath(ctx, (composite.width - width) / 2, y - fontSize / 2 - padY, width, fontSize + padY * 2, Math.round(fontSize * 0.2))
    ctx.fill()
    ctx.fillStyle = '#fff'
    ctx.fillText(line, composite.width / 2, y, Math.max(1, composite.width - 24 - padX * 2))
  })
  ctx.restore()
}

const DEFAULT_MAX_WIDTH = 1280
const BURN_IN_MAX_WIDTH = 1920
const STALLED_MS = 100
const REPAINT_TICK_MS = 1000 / 60
const SAME_REPAINT_MS = 250
const PHONE_STEP_US = 32_000
const FLUSH_FRAME_MS = 100
const FLUSH_LIMIT_MS = 1_000
const HINT_VISIBLE_MS = 9_000

const onPhone = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

declare class MediaStreamTrackGenerator extends MediaStreamTrack {
  constructor(options: { kind: 'video' })
  readonly writable: WritableStream<VideoFrame>
}

const streamOf = (composite: HTMLCanvasElement) => {
  if (!onPhone() || !('MediaStreamTrackGenerator' in globalThis)) {
    return { stream: composite.captureStream(), push: () => {} }
  }
  const track = new MediaStreamTrackGenerator({ kind: 'video' })
  const writer = track.writable.getWriter()
  const push = () => {
    if (!writer.desiredSize) return
    const frame = new VideoFrame(composite, { timestamp: performance.now() * 1000 })
    writer.write(frame).catch(() => frame.close())
  }
  return { stream: new MediaStream([track]), push }
}

const pictureTime = (video: HTMLVideoElement) => {
  try {
    const frame = new VideoFrame(video)
    const { timestamp } = frame
    frame.close()
    return timestamp || NaN
  } catch {
    return NaN
  }
}

export type CompositePipOptions = {
  main: HTMLVideoElement
  second: HTMLVideoElement
  stage: HTMLElement
  mode: 'window' | 'burn-in'
  getPicture: () => HTMLVideoElement | undefined
  onActiveChange: (active: boolean) => void
  onHintChange: (shown: boolean) => void
}

export type CompositePipController = {
  enter: () => Promise<void>
  exit: () => void
  destroy: () => void
  setPicture: (picture?: HTMLVideoElement) => void
  isActive: () => boolean
  getMirror: () => HTMLVideoElement | undefined
}

/** Drive a single canvas-backed mirror video for native PiP (`window` on Chromium, `burn-in` on Firefox). */
export const createCompositePip = (options: CompositePipOptions): CompositePipController => {
  const { main, second, stage, mode, getPicture, onActiveChange, onHintChange } = options
  const maxWidth = mode === 'burn-in' ? BURN_IN_MAX_WIDTH : DEFAULT_MAX_WIDTH
  let active = false
  let destroyed = false
  let composite: HTMLCanvasElement | undefined
  let context: CanvasRenderingContext2D | undefined
  let stream: MediaStream | undefined
  let push: (() => void) | undefined
  let mirror: HTMLVideoElement | undefined
  let frameHandle: number | undefined
  let frameOwner: HTMLVideoElement | undefined
  let frameKind: 'rvfc' | 'raf' | undefined
  let repaint: ReturnType<typeof setInterval> | undefined
  let hintTimer: ReturnType<typeof setTimeout> | undefined
  let lastFrame = 0
  let lastPaint = 0
  let painted = NaN
  let syncing = false
  let releaseSync: (() => void) | undefined
  let flushing = false
  let flushAgain = false
  let bootPause: HTMLVideoElement | undefined
  let savedDisablePip: [boolean, boolean] | undefined
  let watchedPicture: HTMLVideoElement | undefined
  let mediaBound = false
  let events: AbortController | undefined

  const pickVideo = (): { video: HTMLVideoElement, source: 'main' | 'preview' } => {
    const picture = getPicture()
    if (picture && picture.isConnected && picture.readyState >= 2 && picture.videoWidth > 0) {
      return { video: picture, source: 'preview' }
    }
    return { video: main, source: 'main' }
  }

  const draw = () => {
    if (!composite || !context || !mirror) return
    const { video, source } = pickVideo()
    const ready = video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
    if (ready) {
      const next = computeCompositeSize(video, maxWidth, { width: composite.width, height: composite.height })
      if (composite.width !== next.width || composite.height !== next.height) {
        composite.width = next.width
        composite.height = next.height
      }
      context.drawImage(video, 0, 0, composite.width, composite.height)
    } else {
      context.fillStyle = '#000'
      context.fillRect(0, 0, composite.width, composite.height)
    }
    mirror.dataset.source = source
    drawOverScreen(context, composite, stage)
    if (source === 'main') drawCaptions(context, composite, main)
    lastPaint = performance.now()
    push?.()
  }

  const stopFrameLoop = () => {
    if (frameHandle !== undefined) {
      if (frameKind === 'rvfc' && frameOwner?.cancelVideoFrameCallback) {
        frameOwner.cancelVideoFrameCallback(frameHandle)
      } else {
        cancelAnimationFrame(frameHandle)
      }
    }
    frameHandle = undefined
    frameOwner = undefined
    frameKind = undefined
  }

  const scheduleFrame = () => {
    if (destroyed || !mirror) return
    stopFrameLoop()
    const { video } = pickVideo()
    const loop = () => {
      lastFrame = performance.now()
      draw()
      scheduleFrame()
    }
    if (typeof video.requestVideoFrameCallback === 'function') {
      frameKind = 'rvfc'
      frameOwner = video
      frameHandle = video.requestVideoFrameCallback(loop)
    } else {
      frameKind = 'raf'
      frameHandle = requestAnimationFrame(loop)
    }
  }

  const publishState = () => {
    if (!('mediaSession' in navigator)) return
    try {
      navigator.mediaSession.playbackState = main.paused ? 'paused' : 'playing'
    } catch {}
  }

  const bindMediaSession = (bind: boolean) => {
    if (mode !== 'window' || !('mediaSession' in navigator)) return
    if (bind === mediaBound) return
    mediaBound = bind
    const actions: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => { void main.play().catch(() => {}) }],
      ['pause', () => { main.pause() }],
    ]
    if (!bind) {
      if (navigator.mediaSession.metadata !== null) {
        try { navigator.mediaSession.playbackState = main.ended ? 'none' : main.paused ? 'paused' : 'playing' } catch {}
        return
      }
      for (const [action] of actions) {
        try { navigator.mediaSession.setActionHandler(action, null) } catch {}
      }
      try { navigator.mediaSession.playbackState = 'none' } catch {}
      return
    }
    for (const [action, handler] of actions) {
      try { navigator.mediaSession.setActionHandler(action, handler) } catch {}
    }
  }

  const suppressNextMirrorPlay = (target: HTMLVideoElement) => {
    releaseSync?.()
    syncing = true
    const release = () => {
      if (releaseSync !== release) return
      clearTimeout(timer)
      target.removeEventListener('play', release)
      releaseSync = undefined
      syncing = false
    }
    releaseSync = release
    const timer = setTimeout(release, FLUSH_FRAME_MS)
    target.addEventListener('play', release, { once: true })
    return release
  }

  const playMirrorSilently = (target: HTMLVideoElement) => {
    const release = suppressNextMirrorPlay(target)
    void target.play().catch((error: unknown) => {
      if ((error as DOMException)?.name !== 'AbortError') release()
    })
  }

  const onVideoSeeked = () => {
    if (mode !== 'burn-in' || !mirror || !main.paused || flushing) return
    flushAgain = false
    flushing = true
    const target = mirror
    draw()
    void target.play()
      .then(() => new Promise<void>(resolve => {
        setTimeout(resolve, FLUSH_LIMIT_MS)
        if (typeof target.requestVideoFrameCallback === 'function') {
          target.requestVideoFrameCallback(() => resolve())
        }
        draw()
      }))
      .catch(() => {})
      .finally(() => {
        if (main.paused) target.pause()
        setTimeout(() => {
          flushing = false
          if (flushAgain) onVideoSeeked()
        }, FLUSH_FRAME_MS)
      })
  }

  const onPictureReady = () => {
    if (!mirror) return
    draw()
    scheduleFrame()
  }

  const watchPicture = (picture?: HTMLVideoElement) => {
    if (watchedPicture === picture) return
    if (watchedPicture) {
      watchedPicture.removeEventListener('loadeddata', onPictureReady)
      watchedPicture.removeEventListener('canplay', onPictureReady)
      watchedPicture.removeEventListener('resize', onPictureReady)
    }
    watchedPicture = picture
    if (watchedPicture) {
      watchedPicture.addEventListener('loadeddata', onPictureReady)
      watchedPicture.addEventListener('canplay', onPictureReady)
      watchedPicture.addEventListener('resize', onPictureReady)
    }
  }

  const teardown = (notify: boolean) => {
    const wasActive = active
    active = false
    stopFrameLoop()
    if (repaint !== undefined) {
      clearInterval(repaint)
      repaint = undefined
    }
    if (hintTimer !== undefined) {
      clearTimeout(hintTimer)
      hintTimer = undefined
    }
    releaseSync?.()
    events?.abort()
    events = undefined
    watchPicture(undefined)
    if (mediaBound) bindMediaSession(false)
    if (savedDisablePip) {
      main.disablePictureInPicture = savedDisablePip[0]
      second.disablePictureInPicture = savedDisablePip[1]
      savedDisablePip = undefined
    }
    if (stream) {
      for (const track of stream.getTracks()) track.stop()
      stream = undefined
    }
    const oldMirror = mirror
    mirror = undefined
    composite = undefined
    context = undefined
    push = undefined
    bootPause = undefined
    flushing = false
    flushAgain = false
    if (oldMirror) {
      if (document.pictureInPictureElement === oldMirror) {
        void document.exitPictureInPicture().catch(() => {})
      }
      oldMirror.srcObject = null
      oldMirror.remove()
    }
    if (notify) {
      onHintChange(false)
      if (wasActive) onActiveChange(false)
    }
  }

  const attachListeners = (target: HTMLVideoElement) => {
    const controller = new AbortController()
    const { signal } = controller
    events = controller
    target.addEventListener('play', () => {
      if (syncing || flushing || !main.paused) return
      void main.play().catch(() => {})
    }, { signal })
    target.addEventListener('pause', () => {
      if (bootPause && bootPause === target) { bootPause = undefined; return }
      if (syncing || flushing) return
      if (!main.paused) main.pause()
      if (mode === 'burn-in') return
      playMirrorSilently(target)
    }, { signal })
    if (mode === 'window') {
      target.addEventListener('leavepictureinpicture', () => teardown(true), { signal })
    }
    main.addEventListener('play', () => {
      if (mode === 'window') publishState()
      playMirrorSilently(target)
    }, { signal })
    main.addEventListener('pause', () => {
      if (mode === 'window') publishState()
      if (mode === 'burn-in') target.pause()
    }, { signal })
    main.addEventListener('seeked', () => {
      if (mode === 'burn-in' && main.paused) {
        if (flushing) { flushAgain = true; return }
        onVideoSeeked()
      } else {
        draw()
      }
    }, { signal })
    for (const type of ['loadeddata', 'emptied']) {
      main.addEventListener(type, () => {
        draw()
        scheduleFrame()
      }, { signal })
    }
  }

  const startRepaintTimer = () => {
    const step = onPhone() ? PHONE_STEP_US : 1
    repaint = setInterval(() => {
      if (!mirror || !composite) return
      const now = performance.now()
      if (now - lastFrame < STALLED_MS) return
      const { video } = pickVideo()
      const current = pictureTime(video)
      const same = video.paused || Math.abs(current - painted) < step * (video.playbackRate || 1)
      if (same && now - lastPaint < SAME_REPAINT_MS) return
      painted = current
      draw()
    }, REPAINT_TICK_MS)
  }

  const enter = async () => {
    if (destroyed || active) return
    const size = computeCompositeSize(pickVideo().video, maxWidth)
    const canvas = Object.assign(document.createElement('canvas'), size)
    // Keep alpha enabled: `{ alpha: false }` stalls captureStream() after the first frame in Chromium.
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Picture in picture canvas has no 2d context')
    const target = document.createElement('video')
    target.className = 'pip-mirror'
    target.dataset.mode = mode
    target.muted = true
    target.defaultMuted = true
    target.playsInline = true
    if (mode === 'window') target.setAttribute('aria-hidden', 'true')
    composite = canvas
    context = ctx
    mirror = target
    draw()
    const captured = streamOf(canvas)
    stream = captured.stream
    push = captured.push
    push()
    target.srcObject = stream
    second.after(target)
    watchPicture(getPicture())
    scheduleFrame()
    startRepaintTimer()

    let bootPlaying = true
    const onBootPlay = () => { bootPlaying = false }
    target.addEventListener('play', onBootPlay, { once: true })
    void target.play().catch(onBootPlay)

    if (target.readyState === 0) {
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); target.removeEventListener('loadedmetadata', done); resolve() }
        const timer = setTimeout(done, 1000)
        target.addEventListener('loadedmetadata', done, { once: true })
      })
    }

    if (destroyed || mirror !== target) {
      target.removeEventListener('play', onBootPlay)
      target.remove()
      return
    }

    target.removeEventListener('play', onBootPlay)
    attachListeners(target)
    if (bootPlaying) suppressNextMirrorPlay(target)

    if (mode === 'burn-in') {
      savedDisablePip = [main.disablePictureInPicture, second.disablePictureInPicture]
      main.disablePictureInPicture = true
      second.disablePictureInPicture = true
      if (main.paused && !target.paused) {
        bootPause = target
        target.pause()
      }
      active = true
      onActiveChange(true)
      onHintChange(true)
      hintTimer = setTimeout(() => {
        hintTimer = undefined
        onHintChange(false)
      }, HINT_VISIBLE_MS)
      return
    }

    bindMediaSession(true)
    publishState()
    try {
      await target.requestPictureInPicture()
    } catch (error) {
      teardown(true)
      throw error
    }
    if (destroyed || mirror !== target) return
    active = true
    onActiveChange(true)
  }

  return {
    enter,
    exit: () => teardown(true),
    destroy: () => {
      destroyed = true
      teardown(false)
    },
    setPicture: (picture?: HTMLVideoElement) => {
      if (destroyed || !mirror) return
      watchPicture(picture)
      draw()
      scheduleFrame()
    },
    isActive: () => active,
    getMirror: () => mirror,
  }
}
