import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { computeCompositeSize, detectPipMode, drawCaptions, drawOverScreen, isCorsImageOrigin } from '../../../src/player/pip-composite'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('detectPipMode', () => {
  it('selects window mode on desktop Chromium with captureStream and requestPictureInPicture', () => {
    expect(detectPipMode({ canComposite: true, canOpenWindow: true, isGecko: false, isAppleTouch: false })).toBe('window')
  })

  it('selects burn-in mode on Firefox/Gecko without requestPictureInPicture', () => {
    expect(detectPipMode({ canComposite: true, canOpenWindow: false, isGecko: true, isAppleTouch: false })).toBe('burn-in')
  })

  it('selects direct mode on iOS WebKit touch when native PiP is available', () => {
    expect(detectPipMode({ canComposite: true, canOpenWindow: true, isGecko: false, isAppleTouch: true })).toBe('direct')
  })

  it('returns direct when captureStream is unavailable and returns null when PiP is disabled', () => {
    expect(detectPipMode({ canComposite: false, canOpenWindow: true, isGecko: false, isAppleTouch: false })).toBe('direct')
    expect(detectPipMode({ canComposite: true, canOpenWindow: false, isGecko: false, isAppleTouch: false })).toBeNull()
    expect(detectPipMode({ canComposite: true, canOpenWindow: false, isGecko: true, isAppleTouch: true })).toBeNull()
  })
})

describe('computeCompositeSize', () => {
  it('keeps resolution stable when switching from 1080p main to 480p preview with the same aspect ratio', () => {
    const mainSize = computeCompositeSize({ videoWidth: 1920, videoHeight: 1080 }, 1280)
    expect(mainSize).toEqual({ width: 1280, height: 720 })
    expect(computeCompositeSize({ videoWidth: 854, videoHeight: 480 }, 1280, mainSize)).toEqual(mainSize)
  })

  it('updates when aspect ratio changes or a larger video starts', () => {
    const landscape = { width: 640, height: 360 }
    expect(computeCompositeSize({ videoWidth: 720, videoHeight: 1280 }, 1280, landscape)).toEqual({ width: 720, height: 1280 })
    expect(computeCompositeSize({ videoWidth: 1920, videoHeight: 1080 }, 1280, landscape)).toEqual({ width: 1280, height: 720 })
  })

  it('falls back to previous dimensions or 16:9 before metadata arrives', () => {
    expect(computeCompositeSize({ videoWidth: 0, videoHeight: 0 }, 1280)).toEqual({ width: 1280, height: 720 })
    expect(computeCompositeSize({ videoWidth: 0, videoHeight: 0 }, 1280, { width: 800, height: 450 })).toEqual({ width: 800, height: 450 })
  })
})

describe('isCorsImageOrigin', () => {
  it('allows only verified CORS emote and badge CDNs', () => {
    expect(isCorsImageOrigin('https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0')).toBe(true)
    expect(isCorsImageOrigin('https://cdn.7tv.app/emote/abc/1x.webp')).toBe(true)
    expect(isCorsImageOrigin('https://cdn.frankerfacez.com/emote/25927/1')).toBe(true)
    expect(isCorsImageOrigin('https://cdn.betterttv.net/emote/5f1b0186cf6d2144653d2970/1x.webp')).toBe(false)
    expect(isCorsImageOrigin('https://example.test/emote.png')).toBe(false)
  })
})

describe('drawOverScreen', () => {
  it('scales messages and falls back to alt text for unsafe cross-origin images without calling drawImage', () => {
    class MockElement {
      tagName: string
      nodeType = 1
      childNodes: MockNode[] = []
      style: { visibility?: string } = {}
      constructor(tagName: string) { this.tagName = tagName }
      matches(selector: string) { return selector === '.screen-badges .chat-badge' && this.className === 'chat-badge' }
      className = ''
      alt = ''
      rect = { left: 0, top: 0, width: 0, height: 0 }
      getBoundingClientRect() { return this.rect as DOMRect }
      hasAttribute() { return false }
      querySelectorAll() { return [] as unknown[] }
    }
    type MockNode = MockElement | { nodeType: number, data: string, parentElement: MockElement }
    vi.stubGlobal('Node', { TEXT_NODE: 3 })
    vi.stubGlobal('Element', MockElement)
    vi.stubGlobal('HTMLElement', MockElement)
    vi.stubGlobal('getComputedStyle', (el: MockElement) => ({
      opacity: '1',
      backgroundColor: el.tagName === 'DIV' ? 'rgba(9, 9, 15, 0.8)' : 'transparent',
      borderRadius: '6px',
      fontSize: '20px',
      fontWeight: '700',
      fontFamily: 'sans-serif',
      color: '#ffffff',
    }))

    const img = new MockElement('IMG')
    img.alt = 'CatJAM'
    img.rect = { left: 40, top: 20, width: 24, height: 24 }
    const msg = new MockElement('DIV')
    msg.rect = { left: 20, top: 16, width: 120, height: 32 }
    msg.childNodes = [img]
    const hiddenMsg = new MockElement('DIV')
    hiddenMsg.style.visibility = 'hidden'
    hiddenMsg.rect = { left: 20, top: 80, width: 120, height: 32 }
    const overlay = new MockElement('DIV')
    overlay.rect = { left: 0, top: 0, width: 640, height: 360 }
    overlay.querySelectorAll = () => [msg, hiddenMsg]
    const stage = new MockElement('SECTION')
    stage.querySelectorAll = () => [overlay]

    const drawImage = vi.fn()
    const fillText = vi.fn()
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fill: vi.fn(),
      roundRect: vi.fn(),
      drawImage,
      fillText,
      globalAlpha: 1,
      fillStyle: '',
      shadowColor: '',
      shadowBlur: 0,
      font: '',
      textAlign: 'left',
      textBaseline: 'middle',
    } as unknown as CanvasRenderingContext2D

    drawOverScreen(ctx, { width: 1280, height: 720 }, stage as unknown as HTMLElement, { isSafeImage: () => false })
    expect(drawImage).not.toHaveBeenCalled()
    expect(fillText).toHaveBeenCalledWith('CatJAM', 80, 64, 48)
  })
})

describe('drawCaptions', () => {
  it('draws active showing cue lines and ignores hidden tracks', () => {
    const fillText = vi.fn()
    const fill = vi.fn()
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      fill,
      fillText,
      measureText: (text: string) => ({ width: text.length * 10 }),
      font: '',
      fillStyle: '',
      textAlign: 'center',
      textBaseline: 'middle',
    } as unknown as CanvasRenderingContext2D
    const video = {
      textTracks: [
        { kind: 'captions', mode: 'showing', activeCues: [{ text: '<i>Hello</i>\nworld' }] },
        { kind: 'subtitles', mode: 'disabled', activeCues: [{ text: 'Hidden' }] },
      ],
    } as unknown as HTMLVideoElement

    drawCaptions(ctx, { width: 640, height: 360 }, video)
    expect(fillText).toHaveBeenCalledTimes(2)
    expect(fillText.mock.calls[0]?.[0]).toBe('Hello')
    expect(fillText.mock.calls[1]?.[0]).toBe('world')
  })
})
