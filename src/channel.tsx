import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { ShareAnswer, Social } from '@banou/social'
import { Bookmark, BookmarkCheck, Download, Ellipsis, MessageSquare, RefreshCw, Scissors, Upload, UserRound } from 'lucide-preact'
import { clock } from './replay'
import { openFromButton } from './sheet'
import { collection, useCollection, entryKey, type LibraryEntry } from './collection'
import type { WatchDetails } from './player/details'
import type { MediaDetails } from './catalog'
import type { Target } from './routes'
import { channelHref, shareLink } from './routes'
import { Avatar, CopyLink, Logo, Menu, Verified } from './ui'
import { GameLink, Tags } from './featured'
import { ChannelActions, type useChannelActions } from './channel-actions'
import type { CoStream } from './co-stream'
import type { PurchaseIntent } from './purchase'
import { StreamAudience, TogetherMenu } from './stream-audience'
import type { Together } from './stream-together'
import './channel.css'

/** Share spare theater height with the channel toolbar only when it fits without scaling the video down. */
export const useTheaterSpace = (surface: HTMLElement | null, video?: HTMLVideoElement) => {
  useLayoutEffect(() => {
    const info = surface?.nextElementSibling
    const article = surface?.parentElement
    if (!video || !surface || !article || !info?.classList.contains('toolbar')) return
    const measure = () => {
      if (!video.videoWidth && surface.querySelector('.handoff-frame:not([hidden])')) return
      const controls = parseFloat(getComputedStyle(surface).getPropertyValue('--under-video')) || 0
      const infoHeight = info.getBoundingClientRect().height
      const width = surface.getBoundingClientRect().width
      const picture = video.videoWidth ? width * video.videoHeight / video.videoWidth + controls : Infinity
      const top = parseFloat(getComputedStyle(surface).getPropertyValue('--fkn-inset-top')) || 0
      const spare = innerHeight - top - picture - infoHeight
      if (spare >= 0 && innerWidth > 820 && infoHeight > 0) {
        article.style.setProperty('--theater-video', picture + 'px')
        article.style.setProperty('--theater-margin', spare / 2 + 'px')
      } else clear()
    }
    const clear = () => {
      article.style.removeProperty('--theater-video')
      article.style.removeProperty('--theater-margin')
    }
    const observer = new ResizeObserver(measure)
    observer.observe(surface)
    observer.observe(info)
    window.addEventListener('resize', measure)
    video.addEventListener('resize', measure)
    measure()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      video.removeEventListener('resize', measure)
      clear()
    }
  }, [surface, video])
}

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
  together?: Together
  overlay?: boolean
  secondary?: boolean
  closeOverlay: () => void
  actions: ReturnType<typeof useChannelActions>
  signIn: () => void
  purchase?: (intent: PurchaseIntent) => void
  chat?: { shown: boolean, toggle: () => void }
  shareAt?: () => number
  onDownload?: () => void
  openRange?: () => void
  entry?: LibraryEntry
  children?: ComponentChildren
}

/** Both player layouts use the same selection. Never infer live status from a directory thumbnail. */
export const ChannelInfo = ({ target, details, label, live, coStream, together, overlay, secondary, closeOverlay, actions, signIn, purchase, chat, shareAt, onDownload, openRange, entry, children }: Props) => {
  const { saved, settings } = useCollection()
  const bookmarked = entry && saved.some(row => entryKey(row.target) === entryKey(entry.target))
  const Mark = bookmarked ? BookmarkCheck : Bookmark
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
  const partners = live && together?.members.filter(member => member.login !== login)
  const heading = login ? name : details.title || label
  const hasMediaTitle = !!login && target?.kind !== 'live' && !!details.title && heading !== details.title
  const Heading = secondary || hasMediaTitle ? 'strong' : 'h1'
  const Title = hasMediaTitle && !secondary ? 'h1' : 'p'
  const count = details.viewers?.split(' ')[0]
  const info = count && /^\d+$/.test(count) ? Number(count).toLocaleString('en-US') : count
  const link = login ? {
    href: overlay ? channelHref(login) : '#/channel/' + login,
    onClick: (event: MouseEvent) => {
      if (!event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) closeOverlay()
    },
  } : undefined
  const prepareShare = () => {
    setShareTime(shareAt?.() ?? 0)
    setSocialStatus('')
  }
  const sharing = target && <>
    <CopyLink href={shareLink(target)} label="Copy Tally link" />
    {target.kind === 'video' && shareAt && shareTime > 0 &&
      <CopyLink key={shareTime} href={shareLink({ kind: 'video', id: target.id, seconds: shareTime })}
        label={'Copy link at ' + clock(shareTime)} />}
    <button type="button" onClick={event => {
      event.stopPropagation()
      const shareTarget = target.kind === 'video' && shareAt && shareTime > 0
        ? { kind: 'video' as const, id: target.id, seconds: shareTime }
        : target
      shareSocial(shareLink(shareTarget), target.kind === 'live' ? heading : details.title || label)
    }}>Share via Social</button>
    {socialStatus && <p class="menu-status" role="status">{socialStatus}</p>}
  </>
  const avatar = <Avatar name={name} src={details.avatar} size={50} color={details.color} />
  return <div class={overlay ? 'channel-info stream-overlay' : 'channel-info toolbar'} style={{ '--channel': details.color }}>
    <div class="identity">
      {overlay && <Logo />}
      <div class="profile-image" data-live={live || undefined}>
        {link ? <a {...link} aria-label={'View ' + name + ' channel'} tabIndex={-1}>{avatar}</a> : avatar}
      </div>
      <div class="channel-copy">
        <div class="host-line">
          <Heading class="channel-heading" aria-label={secondary || hasMediaTitle ? undefined : label} title={login ? undefined : heading}>
            {link ? <a {...link} data-channel={overlay ? undefined : login}>{heading}</a> : heading}
            {details.verified && <Verified />}
          </Heading>
          {partners && !!partners.length && <span class="stream-partners">with {partners.slice(0, 2).map(member => {
            const content = <><Avatar src={member.avatar} name={member.name} size={21} /><span>{member.name}</span></>
            return <a key={member.login} href={channelHref(member.login)} data-channel={overlay ? undefined : member.login}>{content}</a>
          })}{partners.length > 2 && <small>+{partners.length - 2}</small>}</span>}
          {!overlay && (live && login ? <>
            {!settings.hideCounts && <StreamAudience login={login} viewers={details.viewers ?? ''} game={details.game} title={details.title}
              coStream={coStream} />}
            {details.startedAt && <Uptime startedAt={details.startedAt} />}
          </> : target && target.kind !== 'live' && <small>{target.kind === 'video' ? 'Recording' : 'Clip'}</small>)}
        </div>
        {details.title && details.title !== heading && <Title title={details.title} aria-label={Title === 'h1' ? label : undefined} class="stream-title">{details.title}</Title>}
        <div class="stream-tags">
          {live && login && together && !overlay && <TogetherMenu members={together.members} login={login} />}
          <GameLink row={{ game: details.game ?? '', gameSlug: details.gameSlug }} />
          {details.mature && <span class="mature-label">Mature</span>}
          {overlay ? live && !settings.hideCounts && info && <span>{info} {info === '1' ? 'viewer' : 'viewers'}</span> : <>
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
        {openRange && <button type="button" class="icon-button range-action"
          aria-label={live ? 'Clip a moment' : 'Choose recording range'} title={live ? 'Clip a moment' : 'Choose recording range'}
          aria-haspopup="dialog" onClick={openFromButton(openRange)}><Scissors size={18} /></button>}
        {target && target.kind !== 'live' && !openRange && onDownload && <button type="button" class="icon-button" aria-label="Download" title="Download" aria-haspopup="dialog" onClick={openFromButton(onDownload)}>
          <Download size={19} />
        </button>}
        {target && <Menu name="Share" className="channel-share" icon={<Upload size={19} />} onOpen={prepareShare}>
          {sharing}
          {target.kind !== 'live' && login && <a href={channelHref(login)}>View channel</a>}
        </Menu>}
        {target && <Menu name="More channel options" icon={<Ellipsis size={19} />} onOpen={prepareShare}>
          {login && <a href={'#/channel/' + login}><UserRound size={17} />View channel</a>}
          {entry && <button type="button" onClick={() => collection.toggleSaved(entry)}>
            <Mark size={17} />{bookmarked ? 'Remove bookmark' : 'Save for later'}
          </button>}
          {openRange && <button type="button" class="range-menu-item" aria-haspopup="dialog" onClick={openFromButton(openRange)}>
            <Scissors size={17} />{live ? 'Clip a moment' : 'Choose recording range'}
          </button>}
          {target.kind === 'video' && openRange && onDownload && <button type="button" aria-haspopup="dialog" onClick={openFromButton(onDownload)}>
            <Download size={17} />Download
          </button>}
          <div class="phone-share">{sharing}</div>
          {chat && <button type="button" onClick={chat.toggle}><MessageSquare size={18} />{chat.shown ? 'Hide chat' : 'Show chat'}</button>}
          {target?.kind === 'live' && onDownload && <button type="button" aria-haspopup="dialog" onClick={openFromButton(onDownload)}>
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
