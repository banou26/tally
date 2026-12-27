import { BellRing, CalendarDays, ChevronRight, Cloud, CloudCheck, CloudOff, Keyboard, SlidersHorizontal } from 'lucide-preact'
import { useState } from 'preact/hooks'
import { useCollection, collection } from './collection'
import { Sheet } from './sheet'
import { OptionSwitch, FeedSettings } from './feed-settings'
import { ActivityChoices, type ActivityOptions } from './activity-choices'
import type { Preferences } from './chat/preferences'
import type { PreviewOptions } from './preferences'
import { ChatSize } from './chat/messages'
import type { AmbientOptions } from './player/ambient'
import { channelHref } from './routes'
import type { Channel } from './twitch'
import type { useSettingsSync } from './settings-sync'
import type { useTwitchWatch } from './twitch-watch'
import { TwitchLinks } from './website-links'

const commands = [
  ['/', 'Search'], ['Space or K', 'Play or pause'], ['← or →', 'Seek 15 seconds in recordings, 10 seconds otherwise'],
  ['J or L', 'Seek 10 seconds'], ['L', 'Go live during a broadcast'],
  ['0 to 9', 'Jump to percent in video'], ['↑ or ↓', 'Adjust volume'], ['M', 'Mute'], ['C', 'Captions'],
  ['B', 'Save this moment'], ['S', 'Switch channels'], ['I', 'Mini player'], ['T or Alt + T', 'Theater mode'],
  ['F', 'Fullscreen'], ['Esc', 'Close a panel, mini player or theater'],
  ['Arrow keys', 'Move or resize a focused mini player handle'], ['Home or 0', 'Reset that handle'],
]

const tabs = ['Playback', 'Chat', 'Following', 'Appearance'] as const
type Page = typeof tabs[number]
export type AppPanel = Page | 'Keyboard shortcuts' | 'Notifications'

type Props = {
  sync: ReturnType<typeof useSettingsSync>
  page: AppPanel
  show: (page?: AppPanel) => void
  prefs: Preferences
  change: (patch: Partial<Preferences>) => void
  light: boolean
  toggleTheme: () => void
  keepPlaying: boolean
  twitchWatch: ReturnType<typeof useTwitchWatch>
  activity: ActivityOptions
  setActivity: (patch: Partial<ActivityOptions>) => void
  togglePlaying: () => void
  closeMiniOnHome: boolean
  toggleCloseMini: () => void
  ambient: AmbientOptions
  setAmbient: (value: AmbientOptions) => void
  previews: PreviewOptions
  setPreviews: (patch: Partial<PreviewOptions>) => void
  playing?: HTMLVideoElement
  quality?: number
  setQuality: (height?: number) => void
  openChat?: () => void
  channels: Channel[]
  connected: boolean
}

const Notifications = ({ channels, close, connected }: Pick<Props, 'channels' | 'connected'> & { close: () => void }) => {
  const { reminders } = useCollection()
  const live = channels.filter(row => row.live)
  return <>
    {reminders.map(item => <div class="schedule-item" key={item.key}>
      <CalendarDays size={18} /><a href={item.starts <= Date.now() ? channelHref(item.login) : '#/channel/' + item.login + '/schedule'} onClick={close}>{item.title}
        <small>{item.name} · {new Date(item.starts).toLocaleString()}</small></a>
      <button type="button" onClick={() => collection.toggleReminder(item)}>Remove</button>
    </div>)}
    {live.map(row => <a key={row.login} class="sheet-link" href={channelHref(row.login)} onClick={close}>
      <BellRing size={17} /><span>{row.name} is live<small>{row.title || row.game}</small></span><ChevronRight size={16} />
    </a>)}
    {!live.length && !reminders.length && <p class="sheet-empty">No new alerts</p>}
    {connected && <a class="sheet-link" href="#/following/channels" onClick={close}>
      <SlidersHorizontal size={17} />Manage alerts<ChevronRight size={16} />
    </a>}
  </>
}

/** Group the same controls used in playback, live chat and the directory. */
export const Settings = ({ page, show, prefs, change, light, toggleTheme, keepPlaying, togglePlaying, twitchWatch, ambient, setAmbient, previews, setPreviews,
  activity, setActivity, closeMiniOnHome, toggleCloseMini, quality, setQuality, playing, openChat, channels, connected, sync }: Props) => {
  const { settings } = useCollection()
  const [levels, setLevels] = useState(false)
  const close = () => show()
  if (page === 'Notifications') return <Sheet title={page} close={close} belowHeader>
    <Notifications channels={channels} connected={connected} close={close} />
  </Sheet>
  if (page === 'Keyboard shortcuts') return <Sheet title={page} close={close} wide>
    {commands.map(([key, label]) => <div class="shortcut" key={key}>{label}<kbd>{key}</kbd></div>)}
  </Sheet>
  const qualityPicker = playing?.closest('.player')?.querySelector<HTMLButtonElement>('.direct-quality')
  const currentQuality = playing?.videoHeight ? playing.videoHeight + 'p' : undefined
  const lit = ambient.enabled && ambient.area === 'full-page'
  return <Sheet title="Settings" close={close} wide>
    <div class="tab-strip settings-tabs" role="group" aria-label="Settings sections">
      {tabs.map(tab => <button type="button" key={tab} aria-pressed={tab === page}
        onClick={() => {
          setLevels(false)
          if (tab === 'Chat' && openChat) { close(); openChat() }
          else show(tab)
        }}>{tab}</button>)}
    </div>
    {page === 'Playback' && <>
      <OptionSwitch label="Watch time and Drops" checked={twitchWatch.enabled} toggle={twitchWatch.toggle}
        disabled={!!twitchWatch.reason} description={twitchWatch.reason ?? 'Time watched in this tab and reward progress from Twitch.'} />
      <OptionSwitch label="Keep chat with rewound video" description="Hold later messages until their moment."
        checked={prefs.sync} toggle={() => change({ sync: !prefs.sync })} />
      <OptionSwitch label="Full-page ambient mode" checked={lit}
        toggle={() => setAmbient({ ...ambient, area: 'full-page', enabled: !lit })} />
      <OptionSwitch label="Play previews while browsing" checked={previews.enabled}
        toggle={() => setPreviews({ enabled: !previews.enabled })} />
      {previews.enabled && <>
        <OptionSwitch label="Autoplay featured previews" checked={previews.autoplay}
          toggle={() => setPreviews({ autoplay: !previews.autoplay })} />
        <OptionSwitch label="Sound on previews" checked={previews.sound}
          toggle={() => setPreviews({ sound: !previews.sound })} />
      </>}
      <OptionSwitch label="Show raids" checked={prefs.raids} toggle={() => change({ raids: !prefs.raids })} />
      <OptionSwitch label="Open streams in theater" checked={prefs.autoTheater}
        toggle={() => change({ autoTheater: !prefs.autoTheater })} />
      <OptionSwitch label="Keep watching when browsing" checked={keepPlaying} toggle={togglePlaying} />
      <OptionSwitch label="Close mini player with the Tally logo" checked={closeMiniOnHome} toggle={toggleCloseMini} />
      <ActivityChoices options={activity} change={setActivity} />
      <TwitchLinks />
      <button class="sheet-link" type="button" aria-expanded={playing ? undefined : levels} disabled={!!playing && !qualityPicker}
        onClick={() => {
          if (!playing) return setLevels(!levels)
          close()
          requestAnimationFrame(() => {
            if (qualityPicker?.isConnected) {
              qualityPicker.focus({ preventScroll: true })
              qualityPicker.click()
            }
          })
        }}>
        <SlidersHorizontal size={17} /><span>{playing ? 'Picture quality' : 'Preferred picture quality'}
          <small>{qualityPicker?.getAttribute('aria-description') || currentQuality || (quality ? quality + 'p' : 'Auto')}</small>
        </span><ChevronRight size={16} />
      </button>
      {levels && !playing && <div class="quality-preferences">
        {[undefined, 2160, 1440, 1080, 720, 480, 360, 160].map(height =>
          <button type="button" key={height ?? 0} aria-pressed={quality === height}
            onClick={() => { setQuality(height); setLevels(false) }}>{height ? height + 'p' : 'Auto'}</button>)}
      </div>}
      <button class="sheet-link" type="button" onClick={() => show('Keyboard shortcuts')}>
        <Keyboard size={18} />Keyboard shortcuts<ChevronRight size={16} /></button>
    </>}
    {page === 'Chat' && <>
      <ChatSize prefs={prefs} change={change} />
      <OptionSwitch label="Show timestamps" checked={prefs.timestamps} toggle={() => change({ timestamps: !prefs.timestamps })} />
      <OptionSwitch label="Sync chat after rewind" checked={prefs.sync} toggle={() => change({ sync: !prefs.sync })} />
      <OptionSwitch label="Highlight mentions" checked={prefs.mentions} toggle={() => change({ mentions: !prefs.mentions })} />
      <OptionSwitch label="Chat on the left" checked={prefs.left} toggle={() => change({ left: !prefs.left })} />
      <OptionSwitch label="Readable names" checked={prefs.readable} toggle={() => change({ readable: !prefs.readable })} />
    </>}
    {page === 'Following' && <FeedSettings />}
    {page === 'Appearance' && <>
      <OptionSwitch label="Light theme" checked={light} toggle={toggleTheme} />
      <OptionSwitch label="Smaller thumbnails" checked={settings.compact}
        toggle={() => collection.configure({ compact: !settings.compact })} />
      <OptionSwitch label="Hide viewer counts" checked={settings.hideCounts}
        toggle={() => collection.configure({ hideCounts: !settings.hideCounts })} />
      <OptionSwitch label="Reduce motion" checked={settings.reduce}
        toggle={() => collection.configure({ reduce: !settings.reduce })} />
      <button type="button" class="sheet-link" onClick={sync.retry} disabled={sync.state === 'checking' || sync.state === 'saving'}>
        {sync.state === 'synced' ? <CloudCheck size={17} /> : sync.state === 'offline' ? <CloudOff size={17} /> : <Cloud size={17} />}
        <span>{{
          checking: 'Checking FKN settings…', device: 'Connect FKN', saving: 'Saving settings…',
          synced: 'Sync FKN settings now', locked: 'Unlock FKN settings', offline: 'Retry FKN settings sync',
        }[sync.state]}</span><ChevronRight size={16} />
      </button>
    </>}
  </Sheet>
}
