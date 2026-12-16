import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { publicQuery } from '../catalog'
import { chatError, type ChatAccount, type ChatViewer } from './account'
import { acknowledgeWarning, cheer, deleteMessage } from './submit'
import { previewText } from './filters'
import type { Row } from './history'
import './controls.css'

type Connected = { account: ChatAccount, viewer: ChatViewer }
type Action = (current: () => boolean) => Promise<void>

/** Disallow a second click or a late permission answer after the viewer closes a panel. */
export const useConfirmation = () => {
  const live = useRef(false)
  const busy = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  const confirm = async (action: Action) => {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setError('')
    try {
      await action(() => live.current)
    } catch (error) {
      if (live.current) setError(chatError(error, 'Change not confirmed.'))
    } finally {
      busy.current = false
      if (live.current) setPending(false)
    }
  }
  return { pending, error, confirm, reset: () => setError('') }
}

/** A moderator warning and local channel rules have distinct acknowledgements. Neither sends the draft. */
export const Rules = ({ viewer, account, accept, accepted, acknowledged }: Connected & {
  accept: () => void, accepted: boolean, acknowledged: () => void,
}) => {
  const { pending, error, confirm } = useConfirmation()
  return <div class="chat-control">
    {viewer.warning && <><strong>Moderator warning</strong><p>{viewer.warning.text}</p></>}
    <RuleList rules={viewer.rules} />
    {error && <p role="alert">{error}</p>}
    {viewer.warning ? <button class="primary" disabled={pending} onClick={() => void confirm(async current => {
      await acknowledgeWarning(account, viewer, current)
      if (current()) acknowledged()
    })}>Acknowledge warning</button>
      : !accepted && viewer.rules.length > 0 && <button class="primary" onClick={accept}>I agree</button>}
  </div>
}

const RuleList = ({ rules }: { rules: string[] }) => rules.length
  ? <ul>{rules.map((rule, index) => <li key={index}>{rule}</li>)}</ul>
  : <p>No channel rules posted.</p>

/** No sign-in is needed to read a channel's public rules. */
export const PublicRules = ({ login }: { login: string }) => {
  const [rules, setRules] = useState<string[]>()
  const [error, setError] = useState(false)
  useLayoutEffect(() => {
    const controller = new AbortController()
    void publicQuery<{ user?: { chatSettings?: { rules?: string[] | null } } }>(
      'query TallyRules($login: String!) { user(login: $login) { chatSettings { rules } } }', { login }, controller.signal,
    ).then(({ user }) => {
      const list = user?.chatSettings?.rules
      if (list !== null && (!Array.isArray(list) || list.some(rule => typeof rule !== 'string'))) throw Error()
      if (!controller.signal.aborted) setRules(list ?? [])
    }).catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [login])
  return <div class="chat-control">{rules ? <RuleList rules={rules} /> :
    <p role="status">{error ? 'Rules unavailable.' : 'Loading…'}</p>}</div>
}

/** A deletion must still refer to the visible row that opened this confirmation. */
export const DeleteMessage = ({ account, viewer, row, remove }: Connected & { row: Row, remove: () => void }) => {
  const { pending, error, confirm } = useConfirmation()
  return <div class="chat-control">
    <p>Delete this message from @{row.login}?</p>
    <blockquote>{previewText(row.text)}</blockquote>
    {error && <p role="alert">{error}</p>}
    <button disabled={pending} onClick={() => void confirm(async current => {
      await deleteMessage(account, viewer.channelID, row, current)
      if (current()) remove()
    })}>Delete message</button>
  </div>
}

/** Enter never confirms a paid action. The second screen binds the amount, recipient and exact message. */
export const Cheer = ({ account, viewer, login, sent, buy }: Connected & { login: string, buy?: () => void, sent: (bits: number) => void }) => {
  const { pending, error, confirm, reset } = useConfirmation()
  const [text, setText] = useState('')
  const [amount, setAmount] = useState(String(viewer.minimumCheer ?? 1))
  const [review, setReview] = useState(false)
  const minimum = viewer.minimumCheer
  const max = Math.min(viewer.bits ?? 0, 100000)
  const bits = Number(amount)
  const length = [...('Cheer' + amount + ' ' + text.trim()).trim()].length
  const valid = minimum && /^\d+$/.test(amount) && bits >= minimum && bits <= max && length <= 500 &&
    !/(^|\s)[a-z]+\d+\b/i.test(text) && !/^[/.]/.test(text.trim())
  const buyMore = buy && <button type="button" onClick={buy}>Get Bits</button>
  if (!minimum || max < minimum) return <div class="chat-control">
    {minimum ? 'Minimum cheer is ' + minimum + ' Bits.' : 'Cheering unavailable.'}
    {buyMore}
  </div>
  return <div class="chat-control">
    {review ? <>
      <p>Cheer {bits} Bits on @{login}?</p>
      {text && <blockquote>{text}</blockquote>}
      {error && <p role="alert">{error}</p>}
      <div class="chat-control-buttons">
        <button type="button" disabled={pending} onClick={() => { reset(); setReview(false) }}>Back</button>
        <button type="button" class="primary" disabled={pending || !valid || !!error}
          onClick={() => void confirm(async current => {
            const remaining = await cheer(account, viewer, bits, text, current)
            if (current()) sent(remaining)
          })}>Cheer {bits} Bits</button>
      </div>
    </> : <>
      <label>Bits ({minimum} to {max})<input type="number" min={minimum} max={max} step="1"
        value={amount} onInput={event => setAmount(event.currentTarget.value)} /></label>
      <label>Cheer message<input maxLength={500} value={text} onInput={event => setText(event.currentTarget.value)} /></label>
      <button type="button" class="primary" disabled={!valid} onClick={() => setReview(true)}>Review cheer</button>
      {buyMore}
    </>}
  </div>
}

/** Session-specific capabilities that don't belong in the main toolbar. */
export const Help = ({ signed, mod }: { signed: boolean, mod?: boolean }) =>
  <dl class="chat-control chat-help">
    <dt>/search word</dt><dd>Find messages</dd>
    <dt>/search from:name</dt><dd>Filter by chatter</dd>
    <dt>/rules</dt><dd>Channel rules</dd>
    <dt>/chatters</dt><dd>People in chat</dd>
    {signed && <>
      <dt>/me action</dt><dd>Send an action</dd>
      <dt>/color</dt><dd>Chat identity</dd>
      <dt>/mods, /vips</dt><dd>People by role</dd>
      <dt>/points</dt><dd>Channel rewards</dd>
      <dt>/cheer</dt><dd>Cheer with Bits</dd>
      {mod && <><dt>/mod</dt><dd>Moderation</dd></>}
    </>}
    <dt>Tab / Shift+Tab</dt><dd>Complete word</dd>
    <dt>Up / Down</dt><dd>Sent messages</dd>
  </dl>
