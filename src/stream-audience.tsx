import { useEffect, useState } from 'preact/hooks'
import { ChevronDown, Eye, RadioTower, UsersRound } from 'lucide-preact'
import { compactCount } from './catalog'
import type { CoStream } from './co-stream'
import type { Together } from './stream-together'
import { channelHref } from './routes'
import { Avatar, Menu } from './ui'
import './stream-audience.css'

type Props = {
  login: string, viewers: string, game?: string, title?: string, coStream?: CoStream
}

/** The same participant list opens from the channel tags or the active shared room. */
export const TogetherMenu = ({ members, login, chat = false }: { members: Together['members'], login: string, chat?: boolean }) => {
  const label = chat ? 'Shared Chat' : 'Streaming Together'
  return <Menu name={label} groupName={label + ' channels'} align="left" className={'together-menu' + (chat ? ' shared-room' : '')}
    icon={<>
      {chat ? <span class="shared-avatars">{members.slice(0, 3).map(member =>
        <Avatar key={member.login} src={member.avatar} name={member.name} size={23} />)}</span> : <UsersRound size={16} />}
      <span>{label}</span><ChevronDown size={14} />
    </>}>
    {members.map(member => {
      const content = <><Avatar src={member.avatar} name={member.name} size={23} /><span>{member.name}</span></>
      return member.link && member.login !== login
        ? <a key={member.login} href={channelHref(member.login)} data-channel={member.login}>{content}</a>
        : <div key={member.login} aria-current={member.login === login ? 'page' : undefined}>{content}</div>
    })}
  </Menu>
}

const AudienceRow = ({ member, login }: { member: CoStream['main'], login: string }) => {
  const count = member.viewers.toLocaleString('en-US') + (member.viewers === 1 ? ' viewer' : ' viewers')
  const row = <>
    <Avatar src={member.avatar} name={member.name} size={24} />
    <span class="broadcaster-name">{member.name}</span>
    <span class="live-dot" title={count} aria-label={count}>{compactCount(String(member.viewers))}</span>
  </>
  return member.link
    ? <a class="audience-row" href={channelHref(member.login)} data-channel={member.login} aria-current={member.login === login ? 'page' : undefined}>{row}</a>
    : <div class="audience-row">{row}</div>
}

/** The audience count and channel switcher share the same expiring broadcast membership. */
export const useActiveCoStream = (login?: string, startedAt?: string, coStream?: CoStream) => {
  const [expired, setExpired] = useState<number>()
  const expires = coStream?.expires
  useEffect(() => {
    if (!expires) return
    const timer = setTimeout(() => setExpired(expires), Math.max(0, expires - Date.now()))
    return () => clearTimeout(timer)
  }, [expires])

  if (coStream && coStream.login === login && expires !== expired && coStream.expires > Date.now() &&
    (!startedAt || Date.parse(startedAt) === coStream.start)) return coStream
}

export const StreamAudience = ({ login, viewers, game, title, coStream }: Props) => {
  if (!coStream) {
    // "1,234" is a whole number, but "1,2 k" is how Twitch writes 1,200 in several languages.
    return viewers ? <span class="viewers" title="Viewers"><Eye size={15} />{compactCount(viewers.replace(/,(?=\d{3}(?!\d))/g, ''))}</span> : null
  }
  const total = coStream.total.toLocaleString('en-US')
  const more = coStream.count - coStream.guests.length
  return <Menu key={login + coStream.start} className="viewers stream-audience" groupName="Co-stream details"
    name={'Co-stream, ' + total + (coStream.total === 1 ? ' combined viewer' : ' combined viewers')}
    icon={<><RadioTower size={17} />{total}<ChevronDown size={14} /></>}>
    {coStream.showTitle && game && <p>{game}</p>}
    {coStream.showTitle && title && <p>{title}</p>}
    <h2>Main stream</h2>
    <AudienceRow member={coStream.main} login={login} />
    <hr />
    <h2>Co-streamers</h2>
    {coStream.guests.map(row => <AudienceRow key={row.login} member={row} login={login} />)}
    {more > 0 && <strong>+ {more.toLocaleString('en-US')} {more === 1 ? 'co-streamer' : 'co-streamers'}</strong>}
  </Menu>
}
