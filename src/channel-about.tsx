import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Link2 } from 'lucide-preact'
import { channelAbout, type ProfileLink } from './about'
import { compactCount } from './catalog'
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

const Profile = ({ link, children }: { link: ProfileLink, children?: ComponentChildren }) => {
  // The installed app runs in a frame without popups. CopyLink also handles unavailable clipboard access.
  if (window.top !== window) return <>{children}<CopyLink href={link.href} label={'Copy ' + link.label + ' link'} /></>
  return <a href={link.href} target="_blank" rel="noopener noreferrer nofollow ugc" referrerPolicy="no-referrer" title={link.site}>
    {children || <><Brand site={link.site} />{link.label}</>}
  </a>
}

const Body = ({ text }: { text: string }) => <>
  {text.split(/\n\s*\n/).map((paragraph, index) => <p key={index}>
    {paragraph.trim().split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*)/).map((part, i) =>
      i % 2 === 0 ? part : part.startsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : <em key={i}>{part.slice(1, -1)}</em>)}
  </p>)}
</>

type About = Awaited<ReturnType<typeof channelAbout>>
const CreatorPanel = ({ panel }: { panel: NonNullable<About>['panels'][number] }) => {
  const [failed, setFailed] = useState(false)
  const { title, image, body, link } = panel
  // WebKit can start loading as soon as src is assigned.
  const art = image && !failed ? <img loading="lazy" referrerPolicy="no-referrer" src={image} alt={link?.label ?? ''}
    onError={() => setFailed(true)} /> : null
  return <div class="creator-panel">
    {title && <h3>{title}</h3>}
    {link ? <Profile link={link}>{art}</Profile> : art}
    {body && <Body text={body} />}
  </div>
}

/** Keep the existing description visible while additional public channel information loads on scroll. */
export const ChannelAbout = ({ login, name, description, verified }: {
  login: string, name: string, description?: string, verified?: boolean,
}) => {
  const marker = useRef<HTMLDivElement>(null)
  const [result, setResult] = useState<{ login: string, data?: About }>()
  const current = result?.login === login ? result : undefined
  const data = current?.data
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
    {!!data?.panels.length && <div class="creator-panels">
      {data.panels.map((panel, i) => <CreatorPanel key={i} panel={panel} />)}
    </div>}
  </section>
}
