import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ShareAnswer, Social } from '@banou/social'
import { Download, EllipsisVertical, MessageSquare, RefreshCw, Upload } from 'lucide-preact'
import { clock } from './replay'
import type { WatchDetails } from './player/details'
import type { MediaDetails } from './catalog'
import type { Target } from './routes'
import { channelHref, shareLink } from './routes'
import { Avatar, CopyLink, Logo, Menu, Verified } from './ui'
import { GameLink, Tags } from './featured'
import { ChannelActions, type useChannelActions } from './channel-actions'
import type { CoStream } from './co-stream'
import type { PurchaseIntent } from './purchase'
import { StreamAudience } from './stream-audience'
import './channel.css'

const Uptime = ({ startedAt }: { startedAt: string }) => {
  const start = Date.parse(startedAt)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!Number.isFinite(start)) return
    const id = setInterval(() => { if (!document.hidden) setNow(Date.now()) }, 1000)
    return () => clearInterval(id)
  }, [start])
  if (!Number.isFinite(start) || start > now) return null
  return <time title="Stream uptime" dateTime={startedAt}>{clock((now - start) / 1000)}</time>
}

const publishedDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', numberingSystem: 'latn' })

type Props = {
  target?: Target
  details: WatchDetails & MediaDetails & { gameSlug?: string, color?: string }
  label: string
  live: boolean
  coStream?: CoStream
  overlay?: boolean
  secondary?: boolean
  closeOverlay: () => void
  actions: ReturnType<typeof useChannelActions>
  signIn: () => void
  purchase?: (intent: PurchaseIntent) => void
  chat?: { shown: boolean, toggle: () => void }
  shareAt?: () => number
  onDownload?: () => void
  children?: ComponentChildren
}

/** Both player layouts use the same selection. Never infer live status from a directory thumbnail. */
export const ChannelInfo = ({ target, details, label, live, coStream, overlay, secondary, closeOverlay, actions, signIn, purchase, chat, shareAt, onDownload, children }: Props) => {
  const [shareTime, setShareTime] = useState(0)
  const [socialStatus, setSocialStatus] = useState('')
  const socialRef = useRef<{ ask?: unknown, share?: Social['share'] } | undefined>(undefined)
  const socialLoad = useRef<Promise<typeof socialRef.current> | undefined>(undefined)
  const preloadSocial = () => {
    if (socialRef.current) return Promise.resolve(socialRef.current)
    return socialLoad.current ??= import('@banou/social')
      .then(mod => (socialRef.current = mod.social))
      .catch(() => undefined)
  }
  const shareSocial = (url: string, title: string) => {
    const finish = (result?: ShareAnswer) => {
      if (!result) setSocialStatus('Social unavailable.')
      else if (!result.ok) setSocialStatus(result.reason === 'blocked' ? 'Allow popups to share on Social.' : 'Couldn\u2019t share to Social.')
      else setSocialStatus('')
    }
    const loaded = socialRef.current
    if (loaded?.share) {
      void loaded.share({ url, title }).then(finish, () => setSocialStatus('Couldn\u2019t share to Social.'))
      return
    }
    void preloadSocial().then(mod => {
      if (!mod?.share) return setSocialStatus('Social unavailable.')
      return mod.share({ url, title }).then(finish, () => setSocialStatus('Couldn\u2019t share to Social.'))
    }, () => setSocialStatus('Social unavailable.'))
  }
  const login = target?.kind === 'live' ? target.id : details.login
  const name = details.name || label
  const heading = target?.kind === 'live' ? name : details.title || label
  const Heading = secondary ? 'strong' : 'h1'
  const count = details.viewers?.split(' ')[0]
  const info = count && /^\d+$/.test(count) ? Number(count).toLocaleString('en-US') : count
  const link = overlay && login ? {
    href: channelHref(login),
    onClick: (event: MouseEvent) => {
      if (!event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) closeOverlay()
    },
  } : undefined
  const avatar = <Avatar name={name} src={details.avatar} size={64} color={details.color} />
  return <div class={overlay ? 'channel-info stream-overlay' : 'channel-info toolbar'} style={{ '--channel': details.color }}>
    <div class="identity">
      {overlay && <Logo />}
      <div class="profile-image" data-live={live || undefined}>
        {link ? <a {...link} aria-label={'View ' + name + ' channel'} tabIndex={-1}>{avatar}</a> : avatar}
        {live && !overlay && <span class="live-label">LIVE</span>}
      </div>
      <div class="channel-copy">
        <Heading class="channel-heading" aria-label={secondary ? undefined : label} title={heading}>
          {link && target?.kind === 'live' ? <a {...link}>{heading}</a> : heading}
          {target?.kind === 'live' && details.verified && <Verified />}
        </Heading>
        {target?.kind === 'live' && details.title && <p class="stream-title">{details.title}</p>}
        {login && target?.kind !== 'live' && <a href={channelHref(login)} onClick={link?.onClick}>{name}</a>}
        <div class="stream-tags">
          <GameLink row={{ game: details.game ?? '', gameSlug: details.gameSlug }} />
          {overlay ? live && info && <span>{info} {info === '1' ? 'viewer' : 'viewers'}</span> : <>
            <Tags tags={details.tags} />
            {target && target.kind !== 'live' && <>
              {details.views && <span>{details.views}</span>}
              {details.date && Number.isFinite(Date.parse(details.date)) &&
                <time dateTime={details.date}>{publishedDate.format(new Date(details.date))}</time>}
              {details.curator && <span>Clipped by {details.curator}</span>}
            </>}
          </>}
        </div>
      </div>
    </div>
    <div class="channel-tools">
      {login && !secondary && <ChannelActions key={login} login={login} state={actions} signIn={signIn} overlay={!!overlay}
        subscribable={actions.subscribed ? true : (details.subscribable ?? (details.verified ? true : undefined))} channelName={name} purchase={purchase} />}
      {children}
      {overlay && live && <span class="live-label">LIVE</span>}
      {!overlay && <div class="statistics">
        {live && login && <StreamAudience login={login} viewers={info ?? ''} game={details.game} title={details.title}
          startedAt={details.startedAt} coStream={coStream} />}
        {live && details.startedAt && <Uptime startedAt={details.startedAt} />}
        {target && target.kind !== 'live' && onDownload && <button type="button" class="icon-button" aria-label="Download" title="Download" onClick={onDownload}>
          <Download size={19} />
        </button>}
        {target && <Menu name="Share" icon={<Upload size={19} />} onOpen={() => {
          setShareTime(shareAt?.() ?? 0)
          setSocialStatus('')
        }}>
          <CopyLink href={shareLink(target)} label="Copy Tally link" />
          {target.kind === 'video' && shareAt && shareTime > 0 &&
            <CopyLink key={shareTime} href={shareLink({ kind: 'video', id: target.id, seconds: shareTime })}
              label={'Copy link at ' + clock(shareTime)} />}
          <button type="button" onClick={event => {
            event.stopPropagation()
            const shareTarget = target.kind === 'video' && shareAt && shareTime > 0
              ? { kind: 'video' as const, id: target.id, seconds: shareTime }
              : target
            shareSocial(shareLink(shareTarget), heading || label)
          }}>Share via Social</button>
          {socialStatus && <p class="menu-status" role="status">{socialStatus}</p>}
          {target.kind !== 'live' && login && <a href={channelHref(login)}>View channel</a>}
        </Menu>}
        {(chat || (login && actions.signed) || (target?.kind === 'live' && onDownload)) && <Menu name="More channel options" icon={<EllipsisVertical size={19} />}>
          {chat && <button type="button" onClick={chat.toggle}><MessageSquare size={18} />{chat.shown ? 'Hide chat' : 'Show chat'}</button>}
          {target?.kind === 'live' && onDownload && <button type="button" onClick={onDownload}>
            <Download size={18} />Download current broadcast
          </button>}
          {login && actions.signed && <button type="button" disabled={actions.busy} onClick={() => actions.run('read')}>
            <RefreshCw size={18} />Refresh channel status
          </button>}
        </Menu>}
      </div>}
    </div>
  </div>
}
