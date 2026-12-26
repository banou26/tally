import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Bell, BellDot, BellOff, BellRing, Check, ChevronDown, Diamond, Gift, Heart, LoaderCircle, Radio, RefreshCw, Star } from 'lucide-preact'
import { refusal, type Session } from './auth'
import { compactCount } from './catalog'
import { blockedPeople, type Blocked, type ChatSnapshot, type SaveChat } from './chat/account'
import { collection } from './collection'
import type { AccountRail } from './following'
import type { PurchaseIntent } from './purchase'
import { channelAction, levels, subscriptionStatus, type ChannelAction, type NotificationLevel, type Relationship } from './relationship'
import { Menu } from './ui'

type Result = {
  login: string
  owner: Session
  value?: Relationship
  busy: boolean
  /** Still on while the chat is read after the rest. */
  reading: boolean
  message?: string
  subscribed?: boolean
  subChecked?: boolean
}

type Options = {
  session?: Session
  login?: string
  known: boolean
  chat: boolean
  livePlayback?: boolean
  mini?: boolean
  subscribable?: boolean
  connecting: boolean
  expire: () => void
  revoke: () => void
  hydrate?: (account: AccountRail) => void
  record: (state: Relationship) => void
}

/** Keep a single request per selection across theater, fullscreen and toolbar remounts. */
export const useChannelActions = ({ session, login, known, chat, livePlayback, mini, subscribable, connecting, expire, revoke, hydrate, record }: Options) => {
  const [result, setResult] = useState<Result>()
  const [snapshot, setSnapshot] = useState<{ owner: Session, data: ChatSnapshot }>()
  const work = useRef<AbortController | undefined>(undefined)
  const subWork = useRef<AbortController | undefined>(undefined)
  const readingExtras = useRef(false)
  const chatAllowed = useRef(chat)
  chatAllowed.current = chat
  const playerOnly = useRef(false)
  playerOnly.current = !!mini
  const subscribableRef = useRef(!!subscribable)
  subscribableRef.current = !!subscribable
  const current = session && result?.login === login && result?.owner === session ? result : undefined
  const chatData = chat && snapshot && snapshot.owner === session && snapshot.data.login === login ? snapshot.data : undefined
  const saveChat = useCallback<SaveChat>(patch => {
    if (!session || session.signal.aborted || !chatAllowed.current) return
    setSnapshot(old => {
      if (typeof patch !== 'function') return patch.login === login ? { owner: session, data: patch } : old
      if (old?.owner !== session || old.data.login !== login) return old
      return { owner: session, data: patch(old.data) }
    })
  }, [session, login])
  const update = useRef(record)
  update.current = record
  const hydrateRef = useRef(hydrate)
  hydrateRef.current = hydrate
  const run = (action: ChannelAction, automatic = false) => {
    if (!session || !login || session.signal.aborted) return
    if (work.current && !readingExtras.current) return
    work.current?.abort()
    subWork.current?.abort()
    subWork.current = undefined
    readingExtras.current = false
    const controller = new AbortController()
    work.current = controller
    const signal = controller.signal
    const active = () => !signal.aborted && !session.signal.aborted && work.current === controller
    if (action === 'read') setSnapshot(undefined)
    let subscribed = current?.subscribed
    let subChecked = action === 'read' ? false : current?.subChecked
    let value = current?.value ?? (known ? { following: true } : undefined)
    const show = (busy: boolean, message?: string) => {
      if (active()) {
        setResult({
          login, owner: session, value, busy, reading: busy || readingExtras.current, message,
          subscribed, subChecked,
        })
      }
    }
    show(true)
    void channelAction(session, login, action, signal, next => {
      if (!active()) return
      value = next
      update.current(next)
      show(true)
    }, data => {
      if (!active()) return
      hydrateRef.current?.(data)
      if (value) update.current(value)
    }, {
      automatic, allowed: () => chatAllowed.current,
      playback: !!livePlayback,
      playbackOnly: () => document.hidden || playerOnly.current,
      ready: next => {
        if (!active()) return
        readingExtras.current = true
        value = next
        show(false)
      },
      show: data => {
        if (!active()) return
        saveChat(data)
      },
      subscribable: () => subscribableRef.current,
      subscribed: flag => {
        if (!active()) return
        subscribed = flag
        subChecked = true
        show(!readingExtras.current)
      },
    }).then(next => {
      if (!active()) return
      value = next
      update.current(next)
      if (action === 'unfollow' && !next.following) collection.forget(login)
      readingExtras.current = false
      show(false)
      work.current = undefined
    }).catch(error => {
      if (!active()) return
      if (error?.status === 401) return expire()
      const refused = error?.status === 403 || error?.name === 'PermissionDeniedError'
      if (refused && (action === 'read' || error.category === 'storage')) {
        setSnapshot(undefined)
        value = undefined
        subscribed = undefined
        revoke()
      }
      readingExtras.current = false
      show(false, refused ? refusal('Permission declined.') : action === 'read' ? 'Status unavailable.' :
        action === 'notifications' ? 'Notifications unavailable.' : 'Change not confirmed.')
    }).finally(() => {
      if (work.current === controller) work.current = undefined
    })
  }
  useLayoutEffect(() => {
    setResult(undefined)
    setSnapshot(undefined)
    if (session && login) run('read', true)
    return () => {
      work.current?.abort()
      work.current = undefined
      subWork.current?.abort()
      subWork.current = undefined
    }
  }, [session, login, livePlayback])
  useLayoutEffect(() => {
    if (chat) {
      if (current?.value && !current.busy && !work.current) run('read', true)
      return
    }
    if (readingExtras.current && !mini) {
      work.current?.abort()
      work.current = undefined
      readingExtras.current = false
    }
    setSnapshot(undefined)
  }, [chat])
  useLayoutEffect(() => {
    if (!session || !login || !subscribable || !current?.value || current.busy ||
      current.subscribed !== undefined || current.subChecked || work.current || subWork.current || document.hidden) return
    const controller = new AbortController()
    subWork.current = controller
    const signal = AbortSignal.any([controller.signal, session.signal])
    void subscriptionStatus(session, login, signal).then(flag => {
      if (signal.aborted || subWork.current !== controller) return
      setResult(old => old && old.login === login && old.owner === session
        ? { ...old, subChecked: true, ...(typeof flag === 'boolean' && { subscribed: flag }) }
        : old)
    }).catch(() => {
      if (signal.aborted || subWork.current !== controller) return
      setResult(old => old && old.login === login && old.owner === session ? { ...old, subChecked: true } : old)
    }).finally(() => {
      if (subWork.current === controller) subWork.current = undefined
    })
  }, [subscribable, session, login, current?.value, current?.busy, current?.subscribed, current?.subChecked])
  const people = session && blockedPeople.get(session)?.people
  const blocked: Blocked = {
    people: chatData?.viewer.mod ? undefined : people,
    retry: chat && current && !current.reading && !people ? () => run('read') : undefined,
  }
  return {
    signed: !!session, value: current?.value, busy: connecting || (current?.busy ?? !!session), message: current?.message,
    chatData, saveChat, blocked, subscribed: current?.subscribed, subChecked: current?.subChecked, run,
    bits: chatData?.viewer.bits === undefined ? undefined : compactCount(String(chatData.viewer.bits)),
  }
}

const symbols = { personalized: BellDot, always: BellRing, live: Radio, off: BellOff }
type Controls = ReturnType<typeof useChannelActions>

/** Follow changes only on a deliberate press. Unfollow also requires a channel-specific confirmation. */
export const ChannelActions = ({ login, state, signIn, overlay, subscribable, channelName, purchase, creator }: {
  login: string, state: Controls, signIn: () => void, overlay: boolean, creator?: boolean,
  subscribable?: boolean, channelName?: string, purchase?: (intent: PurchaseIntent) => void,
}) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const { signed, value, busy, run, message } = state
  const followed = !!value?.following
  const level = value?.notifications
  const Icon = level ? symbols[level] : Bell
  const label = followed ? 'Unfollow' : 'Follow'
  const pending = (signed || busy) && !value
  const subscribed = state.subscribed === true
  const unknown = state.subscribed === undefined && (signed || busy)
  const subscriptionLabel = subscribed ? 'Subscribed' : unknown ? 'Subscription' : 'Subscribe'
  const support = (event: MouseEvent, intent: PurchaseIntent) => {
    const option = event.currentTarget as HTMLElement
    option.closest('.support-options')?.querySelector<HTMLButtonElement>(':scope > button')?.focus({ preventScroll: true })
    if (signed) purchase?.(intent)
    else signIn()
  }
  return <div class="channel-actions" aria-busy={busy}>
    {pending ? busy ? <span class="follow-status" role="status" aria-label="Checking follow status"><LoaderCircle size={18} /></span>
      : <button type="button" class="retry-status" title={message} aria-label="Retry follow status" onClick={() => run('read')}>
        <RefreshCw size={17} /><span>Retry</span>
      </button>
      : <button type="button" class={'follow' + (followed ? '' : ' primary')} title={label} aria-label={label}
        disabled={busy} onClick={() => {
          if (!signed) return signIn()
          if (followed) dialog.current?.showModal()
          else run('follow')
        }}>
        <Heart size={18} fill={followed ? 'currentColor' : 'none'} />
        {creator && <span>{followed ? 'Following' : 'Follow'}</span>}
      </button>}
    {subscribable && <Menu name={subscriptionLabel} groupName="Support channel"
      className={'support-options' + (subscribed ? ' subscribed' : '')} disabled={!signed && busy}
      icon={<><Star size={17} fill={subscribed ? 'currentColor' : 'none'} />{!overlay && <span>{subscriptionLabel}</span>}</>}>
      <button type="button" aria-haspopup="dialog" onClick={event => support(event, {
        kind: 'subscribe', login, name: channelName, subscribed: state.subscribed ?? 'unknown',
      })}><Star size={17} />{subscribed ? 'Manage subscription' : 'View subscription options'}</button>
      <button type="button" aria-haspopup="dialog"
        onClick={event => support(event, { kind: 'gift', login, name: channelName })}><Gift size={17} />Gift a Sub</button>
      <button type="button" aria-haspopup="dialog" aria-label={state.bits ? 'Get Bits, ' + state.bits + ' Bits' : 'Get Bits'}
        onClick={event => support(event, { kind: 'bits' })}>
        <Diamond size={16} />Get Bits{state.bits && <small>{state.bits} Bits</small>}
      </button>
    </Menu>}
    {followed && <>
      <Menu name={level ? 'Notifications: ' + levels[level] : 'Notifications'} groupName="Channel notifications"
        className="channel-notifications" icon={<><Icon size={18} /><ChevronDown size={15} /></>}
        disabled={busy} onOpen={() => { if (!level) run('notifications') }}>
        {busy ? <span role="status">Loading…</span> : !level ?
          <button type="button" onClick={() => run('notifications')}>Retry notifications</button> :
          (Object.keys(levels) as NotificationLevel[]).map(mode => {
            const Symbol = symbols[mode]
            return <button key={mode} type="button" aria-pressed={mode === level} data-dismiss
              onClick={() => { if (mode !== level) run(mode) }}><Symbol size={17} />
              {levels[mode]}{mode === level && <Check size={16} />}</button>
          })}
      </Menu>
      <dialog ref={dialog} aria-label={'Unfollow ' + login + '?'} class="unfollow-dialog">
        <form method="dialog">
          <h2>Unfollow {login}?</h2>
          <div>
            <button type="submit" autoFocus>Cancel</button>
            <button type="button" class="primary" onClick={() => { dialog.current?.close(); run('unfollow') }}>Unfollow</button>
          </div>
        </form>
      </dialog>
    </>}
    {message && <small role="status" class="channel-error">{message}</small>}
  </div>
}
