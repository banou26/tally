import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Link2, Puzzle, X } from 'lucide-preact'
import { channelAbout, parsePanelMarkdown, type DefaultAboutPanel, type ExtensionAboutPanel, type MarkdownInline, type ProfileLink } from './about'
import type { Session } from './auth'
import { compactCount } from './catalog'
import { openExtensionPanel } from './extension-panel'
import { CopyLink, Verified } from './ui'
import './channel-about.css'

const Brand = ({ site }: { site: ProfileLink['site'] }) => <svg width="18" height="18" viewBox="0 0 20 20"
  fill="currentColor" aria-hidden="true">
  {site === 'YouTube' ? <path fill-rule="evenodd" d="M4 3h12q4 0 4 4v6q0 4-4 4H4q-4 0-4-4V7q0-4 4-4ZM8 7v6l5-3Z" />
    : site === 'X' ? <path fill-rule="evenodd" d="M1 1h5.5l4.8 6.6L17 1h2l-6.8 7.8L19.6 19H14L8.9 12 2.8 19h-2L8 10.8Zm2.6 1.3L14.7 17.7H17L5.9 2.3Z" />
    : site === 'Instagram' ? <g fill="none" stroke="currentColor" stroke-width="1.8">
      <rect x="2" y="2" width="16" height="16" rx="4"/><circle cx="10" cy="10" r="3.8"/><circle cx="15" cy="5" r=".35"/>
    </g> : site === 'TikTok' ? <path d="M10 1h3a5 5 0 0 0 5 5v3a8 8 0 0 1-5-1.8v6.3A5.5 5.5 0 1 1 7.5 8v3a2.5 2.5 0 1 0 2.5 2.5Z" />
    : <Link2 size={20} />}
</svg>

const ExternalLink = ({ href, label, title, children }: {
  href: string, label: string, title?: string, children?: ComponentChildren,
}) => {
  // The installed app runs in a frame without popups. CopyLink also handles unavailable clipboard access.
  if (window.top !== window) return <>{children}<CopyLink href={href} label={'Copy ' + label + ' link'} /></>
  return <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc" referrerPolicy="no-referrer" title={title}>
    {children ?? label}
  </a>
}

const Profile = ({ link, children }: { link: ProfileLink, children?: ComponentChildren }) =>
  <ExternalLink href={link.href} label={link.label} title={link.site}>
    {children || <><Brand site={link.site} />{link.label}</>}
  </ExternalLink>

const InlineNodes = ({ nodes }: { nodes: MarkdownInline[] }) => <>{nodes.map((node, index) => {
  if (node.type === 'text') return node.value
  if (node.type === 'code') return <code key={index}>{node.value}</code>
  if (node.type === 'strong') return <strong key={index}><InlineNodes nodes={node.children} /></strong>
  if (node.type === 'em') return <em key={index}><InlineNodes nodes={node.children} /></em>
  if (node.type === 'del') return <del key={index}><InlineNodes nodes={node.children} /></del>
  return <ExternalLink key={index} href={node.href} label={node.label}>{node.label}</ExternalLink>
})}</>

const Body = ({ text }: { text: string }) => {
  const blocks = parsePanelMarkdown(text)
  return <div class="panel-body">{blocks.map((block, index) => {
    if (block.type === 'heading') {
      const Tag = block.level === 1 ? 'h4' : block.level === 2 ? 'h5' : 'h6'
      return <Tag key={index}><InlineNodes nodes={block.children} /></Tag>
    }
    if (block.type === 'list') {
      return <ul key={index}>{block.items.map((item, i) => <li key={i}><InlineNodes nodes={item} /></li>)}</ul>
    }
    return <p key={index}>{block.lines.map((line, i) => <span key={i}>{i > 0 && <br />}<InlineNodes nodes={line} /></span>)}</p>
  })}</div>
}

const CreatorPanel = ({ panel }: { panel: DefaultAboutPanel }) => {
  const [failed, setFailed] = useState(false)
  const { title, image, alt, body, link } = panel
  // WebKit can start loading as soon as src is assigned.
  const art = image && !failed ? <img loading="lazy" referrerPolicy="no-referrer" src={image} alt={alt ?? link?.label ?? ''}
    onError={() => setFailed(true)} /> : null
  return <div class="creator-panel">
    {title && (link && !art ? <h3><ExternalLink href={link.href} label={link.label}>{title}</ExternalLink></h3> : <h3>{title}</h3>)}
    {link && art ? <Profile link={link}>{art}</Profile> : link && !title ? <Profile link={link} /> : art}
    {body && <Body text={body} />}
  </div>
}

const ExtensionPanelCard = ({ login, panel, session }: { login: string, panel: ExtensionAboutPanel, session?: Session }) => {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'open' | 'denied' | 'unavailable'>('idle')
  const [iconFailed, setIconFailed] = useState(false)
  const active = state === 'loading' || state === 'open'

  useEffect(() => {
    if (!active) return
    const container = host.current
    if (!container) return
    const controller = new AbortController()
    const iframe = document.createElement('iframe')
    iframe.title = 'Twitch extension: ' + panel.name
    iframe.referrerPolicy = 'no-referrer'
    iframe.allow = "autoplay 'none'; encrypted-media *"
    iframe.inert = true
    container.replaceChildren(iframe)
    void openExtensionPanel({
      session,
      login,
      panel,
      iframe,
      signal: controller.signal,
      onReady: () => {
        if (controller.signal.aborted) return
        iframe.inert = false
        setState('open')
      },
      onClose: () => {
        if (!controller.signal.aborted) setState('idle')
      },
    }).then(outcome => {
      if (controller.signal.aborted) return
      if (outcome !== 'open') {
        iframe.remove()
        setState(outcome)
      }
    }, () => {
      if (!controller.signal.aborted) {
        iframe.remove()
        setState('unavailable')
      }
    })
    return () => {
      controller.abort()
      iframe.remove()
    }
  }, [login, panel.extId, panel.slot, session, active])

  return <div class="creator-panel extension-panel-card" data-active={active || undefined}>
    {active && <div class="extension-panel-stage" style={{ height: panel.height + 'px' }}>
      <div class="extension-panel-frame" ref={host} data-ready={state === 'open' || undefined} />
      {state === 'loading' && <div class="extension-panel-loading" role="status">Loading {panel.name}…</div>}
    </div>}
    <div class="extension-panel-head">
      <div class="extension-panel-title">
        {!active && (panel.icon && !iconFailed
          ? <img class="extension-panel-icon" loading="lazy" referrerPolicy="no-referrer" src={panel.icon} alt=""
            onError={() => setIconFailed(true)} />
          : <Puzzle size={20} aria-hidden="true" />)}
        <div>
          <h3>{active ? <ExternalLink href={panel.twitchHref} label={panel.name}>{panel.name}</ExternalLink> : panel.name}</h3>
          {!active && panel.author && <span class="extension-panel-author">{panel.author}</span>}
        </div>
      </div>
      {active && <button type="button" class="icon-button" aria-label={'Close ' + panel.name} onClick={() => setState('idle')}>
        <X size={18} />
      </button>}
    </div>
    {!active && <>
      {panel.summary && <p class="extension-panel-summary">{panel.summary}</p>}
      {(state === 'denied' || state === 'unavailable') && <p class="extension-panel-status" role="status">
        {state === 'denied' ? 'Permission declined to load this extension.' : 'Extension widget unavailable here.'}
      </p>}
      <div class="extension-panel-actions">
        <button type="button" class="primary" onClick={() => setState('loading')}>
          {state === 'denied' || state === 'unavailable' ? 'Retry' : 'Load widget'}
        </button>
        <ExternalLink href={panel.twitchHref} label="Open on Twitch" />
      </div>
    </>}
  </div>
}

type About = Awaited<ReturnType<typeof channelAbout>>

/** Keep the existing description visible while additional public channel information loads on scroll. */
export const ChannelAbout = ({ login, name, description, verified, session }: {
  login: string, name: string, description?: string, verified?: boolean, session?: Session,
}) => {
  const marker = useRef<HTMLDivElement>(null)
  const panels = useRef<HTMLDivElement>(null)
  const [result, setResult] = useState<{ login: string, data?: About }>()
  const current = result?.login === login ? result : undefined
  const data = current?.data
  // Twitch orders panels across each row, then stacks each column independently.
  // Keep the same DOM parents across resizes so an open widget never reloads.
  useLayoutEffect(() => {
    const grid = panels.current
    if (!grid) return
    const cards = Array.from(grid.children) as HTMLElement[]
    const place = () => {
      const style = getComputedStyle(grid)
      const gap = parseFloat(style.columnGap)
      const width = parseFloat(style.getPropertyValue('--panel-width'))
      const columns = Math.min(cards.length, Math.max(1, Math.floor((grid.clientWidth + gap) / (width + gap))))
      grid.style.setProperty('--columns', String(columns))
      cards.forEach((card, index) => { card.style.gridColumn = String(index % columns + 1) })
      const tops = Array<number>(columns).fill(0)
      const heights = cards.map(card => card.getBoundingClientRect().height)
      cards.forEach((card, index) => {
        const col = index % columns
        card.style.marginTop = tops[col] + 'px'
        tops[col] = tops[col]! + heights[index]! + gap
      })
    }
    place()
    let pending = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(pending)
      pending = requestAnimationFrame(place)
    })
    observer.observe(grid)
    for (const card of cards) observer.observe(card)
    return () => { observer.disconnect(); cancelAnimationFrame(pending) }
  }, [data?.panels])
  useEffect(() => {
    if (!marker.current) return
    const controller = new AbortController()
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting || controller.signal.aborted) return
      observer.disconnect()
      const finish = (data?: About) => {
        if (!controller.signal.aborted) setResult({ login, data })
      }
      void channelAbout(login, controller.signal).then(finish, () => finish())
    })
    observer.observe(marker.current)
    return () => { observer.disconnect(); controller.abort() }
  }, [login])

  const count = data?.followers
  const bio = data?.description ?? description
  const summary = !!bio || count !== undefined || !!data?.links.length
  const visible = summary || !!data?.panels.length
  if (current && !visible) return null
  return <section class="channel-about" aria-hidden={!visible} key={login}>
    {visible && <h2>About {name}{verified && <Verified />}</h2>}
    {summary && <div class="creator-summary">
      {count !== undefined && <p title={count + (count === 1 ? ' follower' : ' followers')}>
        <strong>{compactCount(String(count))}</strong>{count === 1 ? ' follower' : ' followers'}
      </p>}
      {bio && <p>{bio}</p>}
      {!!data?.links.length && <div class="creator-links">
        {data.links.map(link => <Profile link={link} key={link.href} />)}
      </div>}
    </div>}
    <div class="about-marker" ref={marker} />
    {!!data?.panels.length && <div class="creator-panels" ref={panels}>
      {data.panels.map((panel, i) => panel.kind === 'extension'
        ? <ExtensionPanelCard key={panel.id ?? panel.slot + ':' + i} login={login} panel={panel} session={session} />
        : <CreatorPanel key={panel.id ?? i} panel={panel} />)}
    </div>}
  </section>
}
