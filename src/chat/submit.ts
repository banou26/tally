import type { Frame } from '@fkn/lib'
import { delay } from '../delay'

export type ChatIntent = { kind: 'editor' | 'identity' } | {
  kind: 'send', draft: string, current: () => boolean, clear: () => void,
}

export const identityButton = 'button:is([data-a-target="chat-badge-carousel-badge-icon"], ' +
  '[data-a-target="chat-identity-button"], [data-test-selector="chat-identity-button"], ' +
  '[aria-label="Chat Identity" i], [aria-label="Identité de discussion" i]):not([aria-expanded="true"])'

const input = ':is([data-a-target="chat-input"], [data-a-target="chat-input"] *)[contenteditable="true"]:not([aria-disabled="true"])'
const blank = input + ':empty:not([data-slate-editor])'
const emptySlate = input + ':has([data-slate-zero-width]):not(:has([data-slate-string], [data-slate-void]))'
const submit = 'button[data-a-target="chat-send-button"]'
const unavailable = '[data-a-target="passport-login-button"], [data-a-target="login-button"], [role="dialog"], dialog[open]'
const probe = { timeout: 1500 }
const read = { ...probe, reason: 'Check that the editor contains the message you chose to send' }

const visible = async (frame: Frame, selector: string) => {
  const elements = frame.locator(selector)
  return (await elements.count(probe)) === 1 && elements.first().isVisible(probe)
}

// The popout can reuse an empty, visible alert for a rejection. Observe it filling without reading its text.
const noticeCount = async (frame: Frame) => {
  const alerts = frame.locator('[role="alert"]:not(:empty)')
  const count = await alerts.count(probe)
  if (count > 8) return Infinity
  const shown = await Promise.all(Array.from({ length: count }, (_, i) => alerts.nth(i).isVisible(probe)))
  return shown.filter(Boolean).length
}

/** Only a live URL can confirm which channel owns this editor. */
export const sameRoom = async (frame: Frame, login: string) => {
  const url = URL.parse(await frame.currentUrl())
  return url?.origin === 'https://www.twitch.tv' && url.pathname === '/popout/' + login + '/chat'
}

const ready = async (frame: Frame, login: string) =>
  await sameRoom(frame, login) && !await frame.locator(unavailable).count(probe) &&
  await visible(frame, identityButton) && await visible(frame, input) && await visible(frame, submit)

// A formatted editor keeps a selection and its own text nodes. Replacing textContent removes
// that structure. Use the browser's normal insert operation only on a visibly empty editor.
// This function runs in the attached document. It sends nothing and returns only a boolean.
const insertText = ({ path, selector, draft }: { path: string, selector: string, draft: string }) => {
  if (location.origin !== 'https://www.twitch.tv' || location.pathname !== path) return false
  const fields = document.querySelectorAll<HTMLElement>(selector)
  const field = fields[0]
  if (fields.length !== 1 || !field?.isContentEditable || !field.getClientRects().length) return false
  const copy = field.cloneNode(true) as HTMLElement
  copy.querySelector('[data-slate-placeholder]')?.remove()
  if (copy.textContent?.replaceAll('\uFEFF', '')) return false
  const caret = field.querySelector('[data-slate-zero-width]')?.firstChild
  const selection = document.getSelection()
  if (!selection || !caret || caret.nodeType !== Node.TEXT_NODE) return false
  field.focus()
  selection.collapse(caret, 0)
  return document.activeElement === field && field.contains(selection.anchorNode) &&
    document.execCommand('insertText', false, draft)
}

/** One explicit Chat press allows at most one click. Leave uncertain outcomes in the visible editor. */
export const submitChat = async (frame: Frame, login: string, intent: Extract<ChatIntent, { kind: 'send' }>,
  signal: AbortSignal, attached: () => boolean): Promise<'cleared' | 'saved' | 'check'> => {
  const draft = intent.draft
  const current = () => !signal.aborted && attached() && intent.current()
  if (!current() || !draft.trim() || [...draft].length > 500 || /^[./]/.test(draft.trimStart()) || /[\r\n]/.test(draft)) return 'saved'

  let clicked = false
  try {
    if (!await ready(frame, login) || !current()) return 'saved'
    // A pre-existing draft stays in its own editor. Do not read or replace it.
    const formatted = await visible(frame, emptySlate)
    if (!formatted && !await visible(frame, blank)) return 'saved'
    const grants = await frame.requestPermissions([
      { category: 'storage', reason: read.reason },
      { category: 'interaction', reason: 'Enter and send your message with the chat controls' },
      ...(formatted ? [{ key: 'frame.evaluate' as const, reason: 'Insert your text at the cursor in the formatted chat editor' }] : []),
    ])
    if (grants.length !== (formatted ? 3 : 2) || !grants.every(g => g.allow) || !current()) return 'saved'
    const field = frame.locator(input).first()
    if (!await ready(frame, login) || !current()) return 'saved'
    if (formatted) {
      if (!await frame.evaluate(insertText, { path: '/popout/' + login + '/chat', selector: emptySlate, draft })) return 'saved'
    } else {
      await frame.locator(blank).first().fill(draft, { timeout: 500, reason: 'Enter your chat message' })
    }
    // Wait for the site's own input processing, then check the destination and exact text again.
    await delay(120, signal)
    const enabled = submit + ':not(:disabled):not([aria-disabled="true"])'
    const notices = await noticeCount(frame)
    if (!Number.isFinite(notices) || !await ready(frame, login) || !await visible(frame, enabled) ||
      await visible(frame, '[data-a-target="chat-error"]') || await field.textContent(read) !== draft ||
      !await sameRoom(frame, login) || !current()) return 'saved'
    clicked = true
    await frame.locator(enabled).first().click({ timeout: 500, reason: 'Send this chat message' })
    // Twitch can clear the editor before reporting a rejection. Watch the full interval
    // before dropping a local draft. The public feed alone supplies posted messages.
    for (const ms of [200, 350, 500]) {
      await delay(ms, signal)
      if (!current() || !await ready(frame, login) || await visible(frame, '[data-a-target="chat-error"]') ||
        await noticeCount(frame) > notices) return 'check'
    }
    const cleared = await visible(frame, input + ':empty') || await visible(frame, emptySlate)
    return cleared && current() ? 'cleared' : 'check'
  } catch {
    return clicked ? 'check' : 'saved'
  }
}
