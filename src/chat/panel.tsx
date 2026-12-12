import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Session } from '../auth'
import { embed, parents } from '../routes'
import { joinChat } from './irc'
import { updateRows } from './history'
import type { Row } from './history'
import { complete, loadEmotes, tokenize } from './emotes'
import type { EmoteMap } from './emotes'
import { classify, nameColor } from './preferences'
import type { Preferences } from './preferences'

type Options = { prefs: Preferences, change: (next: Preferences) => void }
const labels = {
  anonymous: 'Anonymous chat', left: 'Chat on the left', reverse: 'Newest first',
  stripes: 'Alternate row colors', readable: 'Readable names', restore: 'Show removed messages',
  first: 'Highlight first messages', pinned: 'Pin latest highlight', sound: 'Sound on highlights', theater: 'Theater mode',
}

const chime = (context: AudioContext) => {
  const note = context.createOscillator()
  const gain = context.createGain()
  note.connect(gain).connect(context.destination)
  gain.gain.setValueAtTime(0.06, context.currentTime)
  gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18)
  note.start()
  note.stop(context.currentTime + 0.2)
}

/** One chat connection per active channel and identity. The viewer owns preferences across switches. */
export const Chat = ({ login, session, prefs, change }: Options & { login: string, session?: Session }) => {
  const settings = useRef<HTMLDialogElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const audio = useRef<AudioContext | undefined>(undefined)
  const connection = useRef<ReturnType<typeof joinChat> | undefined>(undefined)
  const latest = useRef(prefs)
  latest.current = prefs
  const [rows, setRows] = useState<Row[]>([])
  const [status, setStatus] = useState('connecting')
  const [room, setRoom] = useState('')
  const [draft, setDraft] = useState('')
  const [notice, setNotice] = useState('')
  const [emotes, setEmotes] = useState<EmoteMap>(new Map())
  const auth = prefs.anonymous ? undefined : session

  useEffect(() => {
    if (!prefs.sound) return
    const context = new AudioContext()
    audio.current = context
    return () => {
      audio.current = undefined
      void context.close()
    }
  }, [prefs.sound])

  useEffect(() => {
    setRows([])
    setNotice('')
    setDraft('')
    const chat = joinChat(login, event => {
      if (event.type === 'status') return setStatus(event.status)
      if (event.type === 'room') return setRoom(event.id)
      if (event.type === 'notice') return setNotice(event.text)
      const current = latest.current
      if (event.type === 'message') {
        const kind = classify(event.message, current)
        if (kind === 'hidden') return
        if (kind === 'highlight' && current.sound && audio.current) chime(audio.current)
      }
      setRows(old => updateRows(old, event, current.restore))
    }, auth)
    connection.current = chat
    return () => chat.leave()
  }, [login, auth])

  useEffect(() => {
    if (!prefs.restore) setRows(old => old.filter(row => !row.removed))
  }, [prefs.restore])

  useEffect(() => {
    if (!room) return
    const controller = new AbortController()
    void loadEmotes(room, controller.signal).then(setEmotes, () => {})
    return () => controller.abort()
  }, [room])

  useLayoutEffect(() => {
    if (feed.current && follow.current) feed.current.scrollTop = prefs.reverse ? 0 : feed.current.scrollHeight
  }, [rows, prefs.reverse, emotes])

  const visible = rows.filter(row => classify(row, prefs) !== 'hidden')
  const pinned = prefs.pinned && visible.findLast(row => !row.removed && classify(row, prefs) === 'highlight')
  const renderRow = (row: Row) => <div key={row.id} class={row.removed ? 'removed' : classify(row, prefs)}>
    <b style={{ color: nameColor(row.color, prefs.readable) }}>{row.displayName}</b>{' '}
    {row.removed && <em>Removed </em>}
    {(!row.removed || prefs.restore) && tokenize(row.text, row.emotes, emotes).map(token => typeof token === 'string'
      ? token : <img class="emote" src={token.url} alt={token.code} title={token.code + ' · ' + token.provider} referrerPolicy="no-referrer" />)}
  </div>

  return <aside class="chat">
    <div class="chat-head"><strong>Stream chat</strong>
      <button onClick={() => settings.current?.showModal()}>Chat settings</button>
    </div>
    <dialog ref={settings} aria-label="Chat settings">
      <form method="dialog">
        <h2>Chat settings</h2>
        {(Object.keys(labels) as (keyof typeof labels)[]).map(key =>
          <label class="toggle" key={key}><input type="checkbox" checked={prefs[key]}
            onChange={event => change({ ...prefs, [key]: event.currentTarget.checked })} />{labels[key]}</label>)}
        {(['highlight', 'blocked'] as const).map(key => <label key={key}>
          {key === 'highlight' ? 'Highlight words' : 'Blocked words'}
          <input value={prefs[key]} placeholder="Separate with commas" maxLength={300}
            onInput={event => change({ ...prefs, [key]: event.currentTarget.value })} />
        </label>)}
        <button>Done</button>
      </form>
    </dialog>
    {status === 'unavailable' && !prefs.anonymous
      ? <iframe title="Twitch chat" src={embed({ kind: 'live', id: login }, parents(), true)} />
      : <>
        {pinned && <div class="pin">{renderRow(pinned)}</div>}
        <div class={'messages' + (prefs.stripes ? ' stripes' : '')} ref={feed} role="log"
          onScroll={event => {
            const el = event.currentTarget
            follow.current = prefs.reverse ? el.scrollTop < 30 : el.scrollHeight - el.scrollTop - el.clientHeight < 30
          }}>
          {(prefs.reverse ? visible.reverse() : visible).map(renderRow)}
        </div>
        {notice && <p role="status">{notice}</p>}
        {status !== 'joined' ? <p role="status">{status === 'unavailable' ? 'Guest chat unavailable.' : 'Connecting…'}</p>
          : !auth ? <p>{prefs.anonymous ? 'Anonymous chat' : 'Sign in to chat'}</p>
            : <form class="compose" onSubmit={event => {
              event.preventDefault()
              if (connection.current?.send(draft)) { setDraft(''); setNotice('') }
              else setNotice('Not sent. Try again.')
            }}>
              <input aria-label="Message" placeholder="Send a message" value={draft}
                onInput={event => setDraft(event.currentTarget.value)}
                onKeyDown={event => {
                  if (event.key !== 'Tab' || event.shiftKey) return
                  const input = event.currentTarget
                  const end = input.selectionStart ?? draft.length
                  const prefix = /\S+$/.exec(draft.slice(0, end))?.[0]
                  if (!prefix) return
                  const match = complete(prefix, emotes, visible.map(row => row.displayName))[0]
                  if (!match) return
                  event.preventDefault()
                  input.setRangeText(match + ' ', end - prefix.length, end, 'end')
                  setDraft(input.value)
                }} />
              <button class="primary" disabled={!draft.trim()}>Send</button>
            </form>}
      </>}
  </aside>
}
