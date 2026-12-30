import { render } from 'preact'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { browserRoute, chatRoute, clickedChannel, dropsLink, dropsRoute, fromRoute, leavePublicRoute, route, targetOf } from './routes'
import type { Target } from './routes'
import origins from './origins.json'
import { previewURL } from './catalog'
import { useAccount } from './account'
import type { Session } from './auth'
import { TwitchWatch, useTwitchWatch } from './twitch-watch'
import { Broadcasts } from './browse'
import { OfflineHero, useOfflineBroadcasts } from './offline'
import { Header, PhoneNav } from './header'
import { Settings, type AppPanel } from './settings'
import { CreatorPage, CreatorShelf } from './creator-view'
import { SavedLibrary } from './saved-library'
import { sectionOf } from './sections'
import { collection, entryKey, useCollection, type LibraryEntry } from './collection'
import { useWatchRoom } from './watch-room'
import { useActiveCoStream } from './stream-audience'
import { useStreamTogether } from './stream-together'
import { initialRoute, useRecordingProgress } from './watch-history'
import { openWebsiteEntry, OriginalLink, WebsiteChoices } from './website-links'
import { useVisibleViewport } from './viewport'
import { TEXT_FIELDS } from './ui'
import { clock, type SeekWindow } from './replay'
import type { StreamControls } from './player/engine'
import type { VodStoryboard } from './player/storyboard'
import { ChannelInfo, useTheaterSpace } from './channel'
import { ChannelCards } from './channel-card'
import { ChannelAbout } from './channel-about'
import { StoryViewer } from './story-viewer'
import { DropsDialog, DropsPage } from './drops-dialog'
import type { DropView } from './drops'
import { PurchaseDialog } from './purchase-dialog'
import { DownloadDialog, LiveRangeDialog } from './download-dialog'
import { TwitchClipDialog } from './twitch-clip-dialog'
import type { CdnArchive } from './player/cdn-archive'
import { recordingRoot } from './player/twitch'
import type { PurchaseIntent } from './purchase'
import { useChannelActions } from './channel-actions'
import type { WatchDetails } from './player/details'
import { viewOf, searchLink, useDirectory, useChannel, useMediaDetails } from './directory'
import { Explore } from './explore'
import { Following } from './following-view'
import { CreatorClips } from './creator-clips'
import { Chat } from './chat/panel'
import { useBonusSession } from './chat/points'
import { VodChat } from './chat/vod-panel'
import { OverlaySettings } from './chat/overlay-settings'
import type { OverlayOptions } from './chat/overlay-options'
import type { Preferences } from './chat/preferences'
import { loadStored, type FollowOrder, type PreviewOptions, type StoredChatPreferences, type StoredPreferences } from './preferences'
import { syncLibrary } from './library-sync'
import { useSettingsSync } from './settings-sync'
import { RaidCard, useStreamNews } from './raid'
import type { Recording } from './twitch'
import { recordingPosition } from './media'
import { usePageDetails } from './page-details'
import { Player, type DirectVideo, type PlayerPhase } from './player/player'
import { MiniDock } from './player/mini-dock'
import { DirectoryPreviews } from './player/preview'
import { defaultDock, dockPreference } from './player/mini-layout'
import { playerAudio } from './player/audio'
import { ambientDefaults, type AmbientOptions } from './player/ambient'
import { sourceLink } from './player/source'
import { activityOf, type ActivityOptions } from './activity-choices'
import { Together, PartyBadge } from './together'
import { watchParty } from './party'
import { Rail } from './rail'
import { Info, PanelRightOpen, X } from 'lucide-preact'
import './style.css'

const Privacy = () => <main class="privacy">
  <h1>Privacy</h1>
  <p>Tally runs in your browser. These services see your IP address and the requests you make. Twitch controls sign-in and the media it makes available.</p>
  <dl>{Object.entries(origins).map(([purpose, hosts]) => <div key={purpose}>
    <dt>{purpose}</dt><dd>{hosts.join(', ')}</dd>
  </div>)}</dl>
  <p>Twitch handles sign-in and purchases in its own pages. If you sign in with the FKN extension or in FKN Desktop 0.1.0-alpha.3 or later, they open with the Twitch session you have there. Otherwise they load through FKN, which keeps Twitch’s cookies in this browser, and other fkn.app apps use the same Twitch sign-in. Tally keeps to the way you signed in until you log out. With your permission, Tally reads your profile, channel lists, recent broadcasts from channels you follow, playback progress, follow status, notification settings and subscription status. Tally applies your follow and notification choices through the connected channel controls. When you open Drops, Tally reads your campaign progress and claimed rewards from Twitch and sends Twitch the claims you choose. Subscribe, Gift a Sub and Get Bits open Twitch’s own subscription and Bits pages inside an attached frame where Twitch handles payment details directly; Tally never reads or stores payment methods.</p>
  <p>Watch time and Drops counts playback in this tab, including background listening. Tally checks reward progress with Twitch while visible and never sends your local count.</p>
  <p>If you enable earlier guest messages, Tally sends the channel name to recent-messages.robotty.de without cookies. You can turn this off in Chat settings.</p>
  <p>With an FKN account, Tally syncs your theme, playback, previews, chat preferences and filters, sidebar and feed layout through encrypted FKN storage. The first sync can use settings saved in this browser. Signed-out preferences stay on this device.</p>
  <p>Tally keeps your Library: your bookmarks and saved clips, what you played and your place in recordings, which recordings you removed from Continue watching, moments you saved in recordings, reminders, pinned and hidden channels and the categories you follow in Tally. For each item it keeps the public title, channel, picture and category, the name and times you gave a moment, when you changed it, and, after you remove it, that it was removed. The newest 100 recordings and 50 live channels and clips stay in History, and newer ones replace them. Without an FKN account the Library is in this browser only, until you remove it or clear this site’s data. When you connect an FKN account, it moves there, encrypted in your browser before it is sent, and every device with Tally and that account shows it. FKN sees the size of the file and when it changes, not what is in it. A copy stays in this browser, and Tally removes it when it sees that you signed out of FKN. You can remove each item, clear your history, or turn off Save watch history, after which new plays stay in the open tab. What you removed from Continue watching stays removed after you clear your history. Deleting Tally’s data in FKN or your FKN account deletes the Library there.</p>
  <p>When you watch a recording, this tab also keeps its page and your position in seconds for a refresh. Moments saved on a live stream, pictures of moments, tracked chat names and activity stay in this tab and clear on reload.</p>
  <p>This browser remembers which Twitch permissions you declined. It also remembers whether to check Twitch when you open Tally. Log Out clears that choice and the lists that came from your Twitch account across Tally tabs. Your Library stays. After a sign-in with your browser’s or FKN Desktop’s own Twitch session, it also logs you out of Twitch there. After a sign-in through FKN, it removes Twitch’s cookies from FKN, which signs other fkn.app apps out of Twitch too. That does not tell Twitch and leaves twitch.tv in your browser as it was.</p>
  <p>My clips reads titles, thumbnails and clip links from your Creator Dashboard. Choosing a download uses Twitch’s own control for the selected format. Download links stay in the dashboard. When you make a Twitch clip, Tally asks Twitch for the last seconds of the stream with your account. Twitch publishes the part and the title you choose, under your name.</p>
  <p>Tally requests public playback data, playlists and video segments through FKN. With your permission, Tally checks live playback options on subscribed channels and uses your signed-in Twitch account for recordings that require access. When Twitch declines a recording playback token, Tally may read public archive playlists and video segments from Twitch’s CloudFront hosts through FKN. If Twitch keeps a recording on a server that is not listed above, Tally loads it from there. Playback links stay out of the address bar and room messages.</p>
  <p>Chat reads public messages over a guest connection. With your permission, Tally uses your Twitch session in the account directory for earlier messages, chat identity, emotes, the people you blocked, room permissions, balances and rewards. Twitch receives the messages, actions, votes, predictions and redemptions you confirm. Tally checks for and claims free Channel Points bonuses by default during visible live playback. Turn off Auto-claim in Chat settings to stop. Chat history, drafts and muted names stay in this tab until you leave the room. Claim history stays in this Twitch session.</p>
  <p>When you open Tally inside magni.fkn.app, choosing Share 8 seconds sends a short audio clip from the current player to Magni for one song search. Identify music starts with All services selected. When you choose Listen, Magni sends an 8-second fingerprint to Shazam and audio clips to Google and AudD. You can select a single service first.</p>
  <p>For manual and automatic song searches, Tally also sends Magni the public channel link when it knows which channel is playing. Magni can save that link with a match in History. Recognition services do not receive the link. Tally leaves it out for private playback and Watch Together.</p>
  <p>Auto-identify starts on public videos if Magni is already installed for Tally, unless you turn it off. Tally checks the player’s audio locally and sends likely songs through Magni to your selected services at most once every 90 seconds. A sample can include speech or other sounds. Muting, pausing or hiding the tab suspends these checks. Changing videos discards the current sample. Tally syncs only your automatic recognition choice and service. Tally does not use your microphone or save samples or song history.</p>
  <p>Watch Together shares the leader’s Twitch link, position, speed and pause state with the room through FKN. Party messages go to room participants. Social provides the names and pictures people share with the room. If you choose Show friends from Social and allow it there, Tally also marks your friends in the room and shows the names and pictures you see for them in Social. Party chat and drafts clear when you leave or reload, and this tab remembers the party, its host and the page you had open until you leave it or close the tab. Live streams use broadcast timestamps when available. Entered media links and their timing stay private. If you turn on Share live activity, Social can show the public videos you play to your Social friends, if you turn that on in Social, and on Discord, if you connected it there: title, channel, category, picture, link, position, speed and pause state. For a live stream, Discord also shows how long you have had it open. If you turn on invites too, the link opens your party, or the friend’s party you joined, and anyone with it can join. <a href="https://social.fkn.app/privacy" target="_blank" rel="noopener noreferrer">Social’s privacy page</a> says what Social keeps and who can read it.</p>
  <a href="#/">Back to Tally</a>
</main>

const App = () => {
  useVisibleViewport()
  // Before the first look at the collection, so that a card or a hidden channel does not appear or leave a moment later.
  const [refreshLibrary] = useState(syncLibrary)
  const { settings: feed, history: recent, hidden } = useCollection()
  const [panel, setPanel] = useState<AppPanel>()
  const [search, setSearch] = useState(0)
  const [stream, setStream] = useState<StreamControls>()
  const [board, setBoard] = useState<VodStoryboard>()
  const [published, setPublished] = useState(false)
  const [initial] = useState(loadStored)
  const stored = useRef(initial)
  const persist = (patch: Partial<StoredPreferences>) => {
    const next = { ...stored.current, ...patch }
    stored.current = next
    sync.save(next)
  }
  const [direct, setDirect] = useState<DirectVideo>()
  const [mini, setMini] = useState<Target>()
  const [dock, setDock] = useState(initial.dock)
  const [closeMiniOnHome, setCloseMiniOnHome] = useState(initial.closeMiniOnHome)
  const [keepPlaying, setKeepPlaying] = useState(initial.keepPlaying)
  const [lowLatency, setLowLatency] = useState(initial.lowLatency)
  const [previews, setPreviews] = useState(initial.previews)
  const updatePreviews = (patch: Partial<PreviewOptions>) => {
    const next = { ...stored.current.previews, ...patch }
    setPreviews(next)
    persist({ previews: next })
  }
  const playable = useRef<{ video: HTMLVideoElement, target: Target } | undefined>(undefined)
  const lastDirectory = useRef('#/')
  const [recording, setRecording] = useState<Recording & { currentBroadcast?: true }>()
  const archive = recording?.target
  const [{ hash, seconds, invite }, setRoute] = useState(initialRoute)
  const setHash = (hash: string) => setRoute({ hash })
  const selectedRoute = useRef(hash)
  const returnLive = () => setRecording(undefined)
  const select = (next: string) => {
    if (selectedRoute.current === next) returnLive()
    else location.hash = next
  }
  const [watch] = useState(() => watchParty(select))
  useEffect(() => {
    // Once somebody takes an update of FKN, in any tab, every open app has to load again. FKN would do that at once.
    const update = () => {
      const { status } = watch.party.getState()
      const open = status === 'active' || status === 'joining' || document.querySelector('.watch, .standalone-chat, dialog[open]')
      // Moments on a live stream are only in this tab.
      const lost = sync.unsaved() || collection.read().moments.some(({ entry }) => entry.target.kind === 'live')
      if (open || lost || !navigator.onLine) setTimeout(update, 1000)
      else location.reload()
    }
    void import('./platform').then(({ default: fkn }) => fkn.onUpdateTaken(update)).catch(() => {})
  }, [])
  const [sharing, setSharing] = useState(false)
  const [activity, setActivity] = useState(activityOf(initial))
  const [autoMusic, setAutoMusic] = useState(initial.autoMusic)
  const updateActivity = (patch: Partial<ActivityOptions>) => {
    setActivity(old => ({ ...old, ...patch }))
    persist(patch)
  }
  const [audio] = useState(() => playerAudio(initial, sound => persist(sound)))
  const [ambient, setAmbient] = useState<AmbientOptions>(initial.ambient)
  const [showChat, setShowChat] = useState(initial.showChat)
  const [overScreen, setOverScreen] = useState(initial.overScreen)
  const [editingOverlay, setEditingOverlay] = useState(false)
  const updateOverlay = (patch: Partial<OverlayOptions>) => {
    const next = { ...overScreen, ...patch }
    setOverScreen(next)
    persist({ overScreen: next })
  }
  const [quality, setQuality] = useState<number | undefined>(initial.quality)
  const [playbackRate, setPlaybackRate] = useState(initial.playbackRate)
  const [railOrder, setRailOrder] = useState<FollowOrder>(initial.railOrder)
  const [prefs, setPrefs] = useState<Preferences>(() => ({ ...initial.chat, trackedUsers: '', theater: initial.chat.autoTheater }))
  const [light, setLight] = useState(initial.light)
  const updateChat = (patch: Partial<Preferences>) => {
    setPrefs(old => ({ ...old, ...patch }))
    const { theater: _ephemeral, trackedUsers: _names, ...rest } = { ...stored.current.chat, ...patch }
    const changed = (Object.keys(rest) as (keyof StoredChatPreferences)[])
      .some(key => rest[key] !== stored.current.chat[key])
    if (changed) persist({ chat: rest })
  }
  const updateAmbient = (next: AmbientOptions) => {
    setAmbient(next)
    persist({ ambient: next })
  }
  const updateKeepPlaying = (next: boolean) => {
    setKeepPlaying(next)
    persist({ keepPlaying: next })
  }
  const updateLowLatency = (next: boolean) => {
    setLowLatency(next)
    persist({ lowLatency: next })
  }
  const updateShowChat = (next: boolean) => {
    setShowChat(next)
    persist({ showChat: next })
  }
  const updateQuality = (next?: number) => {
    setQuality(next)
    persist({ quality: next })
  }
  const updatePlaybackRate = (next: number) => {
    setPlaybackRate(next)
    persist({ playbackRate: next })
  }
  const updateRailOrder = (next: FollowOrder) => {
    setRailOrder(next)
    persist({ railOrder: next })
  }
  const toggleTheme = () => {
    setLight(old => {
      const next = !old
      persist({ light: next })
      return next
    })
  }
  const [full, setFull] = useState(false)
  const [showDetails, setShowDetails] = useState(false)
  const [watchInfo, setWatchInfo] = useState<{ key: string | number, info: WatchDetails }>()
  const [playback, setPlayback] = useState<{ phase: PlayerPhase, key?: string | number, restricted?: boolean, pasted?: boolean }>({ phase: 'resolving' })
  const [playerVideo, setPlayerVideo] = useState<HTMLVideoElement>()
  const [floatingVideo, setFloatingVideo] = useState<HTMLVideoElement>()
  const inChatWindow = !!floatingVideo && floatingVideo === playerVideo
  const [playing, setPlaying] = useState<string | number>()
  const [archiveLabel, setArchiveLabel] = useState<Recording>()
  const { session, controls, restoring, prompt, chatSignIn, disconnect, reSignIn, logOut, leaving } = useAccount(() => {
    setArchiveLabel(undefined)
    collection.setResume([])
  })
  const [drops, setDrops] = useState<{ owner: Session, view: DropView }>()
  const [stories, setStories] = useState<typeof session>()
  const [purchase, setPurchase] = useState<{ owner: typeof session, intent: PurchaseIntent }>()
  const [download, setDownload] = useState<{ target: Target, archive?: CdnArchive, title?: string, initialRange?: SeekWindow }>()
  const [clipRange, setClipRange] = useState<{ initialRange?: SeekWindow }>()
  const [twitchClip, setTwitchClip] = useState<{ session: Session, login: string, title: string, moment: SeekWindow }>()
  const clipping = twitchClip?.session === session ? twitchClip : undefined
  const openStories = () => setStories(session)
  const openDrops = (id?: string) => {
    if (session) setDrops({ owner: session, view: id ? { id } : 'progress' })
  }
  const openPurchase = async (intent: PurchaseIntent) => {
    // A panel that leaves full screen with the player moves, and its page of Twitch would load again.
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {})
    if (session) setPurchase({ owner: session, intent })
  }
  useLayoutEffect(() => {
    setStories(undefined)
    setDrops(undefined)
    setPurchase(undefined)
    setDownload(undefined)
    setPanel(undefined)
  }, [session, hash])
  const [error, setError] = useState('')
  const target = fromRoute(hash)
  const chatOnly = chatRoute(hash)
  const view = direct ? undefined : viewOf(hash)
  const section = direct ? undefined : sectionOf(hash)
  const creator = section?.kind === 'creator' ? section.login : undefined
  const library = section?.kind === 'library'
  const compact = !!(section || view) && !!mini
  const selected = direct ?? archive ?? target ?? (compact ? mini : undefined)
  const playerKey = selected && (selected.kind === 'direct' ? selected.sequence : selected.kind + '/' + selected.id)
  // The media source changes when a seek crosses the rolling window. The room,
  // channel identity and fullscreen surface still belong to this broadcast.
  const rewind = !direct && recording?.currentBroadcast && target?.kind === 'live' ? target : undefined
  const pageTarget = rewind ?? selected
  const pageKey = rewind ? 'live/' + rewind.id : playerKey
  useLayoutEffect(() => setEditingOverlay(false), [pageKey, compact])
  // Browsing can unmount chat, but the same watch can return. Drop the text when
  // playback ends, the viewer changes or anonymous chat is toggled.
  const dockDraft = useMemo(() => ({ text: '' }), [pageKey, session, prefs.anonymous])
  const { restricted, pasted } = playback.key === playerKey ? playback : {}
  const publicTarget = !restricted && selected?.kind !== 'direct' ? selected : undefined
  const publicPage = publicTarget && (rewind ?? publicTarget)
  const mediaTitle = direct?.source.type === 'hls' ? 'HLS stream' : 'MP4 video'
  const watchClass = compact ? 'watch mini' :
    ['watch', prefs.left && 'left', prefs.theater && 'theater', !showChat && 'hide-chat'].filter(Boolean).join(' ')
  const watchPage = useRef<HTMLDivElement>(null)
  const [videoWrap, setVideoWrap] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const root = watchPage.current
    if (!root || compact || full || prefs.theater || !showChat) return
    // The title, channel actions and recording links wrap independently above chat on phones.
    const intro = [...root.querySelectorAll<HTMLElement>('article > :is(.video-wrap, .toolbar, .recording)')]
    const measure = () => {
      const height = intro.reduce((sum, node) => sum + node.getBoundingClientRect().height, 0)
      root.style.setProperty('--above-chat', Math.ceil(height) + 'px')
    }
    const observer = new ResizeObserver(measure)
    for (const node of intro) observer.observe(node, { box: 'border-box' })
    measure()
    return () => observer.disconnect()
  }, [playerKey, compact, full, prefs.theater, showChat, !!archive])
  // The mini player keeps the same decoder. Its playback subscription must
  // outlive the toolbar, including while another channel profile is open.
  const playingChannel = pageTarget?.kind === 'live' ? pageTarget.id : undefined
  const directory = useDirectory(view?.kind === 'clips' ? undefined : view, session, disconnect, restoring, panel === 'Notifications', playingChannel)
  const revoke = () => {
    directory.revoke()
    setArchiveLabel(undefined)
    collection.setResume([])
  }
  useLayoutEffect(() => {
    if (directory.denied) { collection.setResume([]); setArchiveLabel(undefined) }
  }, [directory.denied])
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-reduce', feed.reduce)
  }, [feed.reduce])
  const channel = target?.kind === 'live' ? target.id : chatOnly
  const active = playing === playerKey && !!playerKey
  useTheaterSpace(videoWrap, prefs.theater && !compact && !full && !inChatWindow ? playerVideo : undefined)
  useRecordingProgress(hash, active && target?.kind === 'video' && !archive ? playerVideo : undefined)
  // Keep the playing channel's recording and badges while browsing, even on another creator's page.
  const needRail = !chatOnly && !directory.rail.live?.length
  const watched = useChannel(channel ?? playingChannel, needRail, compact)
  const creatorPage = useChannel(creator, needRail)
  const current = channel ? watched : creatorPage
  const groups = useStreamTogether(channel, channel ? current?.collaborations : directory.collaborations, hidden)
  const together = channel && (!archive || rewind) ? groups.get(channel) : undefined
  const news = useStreamNews(playingChannel, watched?.profile)
  const over = selected?.kind === 'live' && playback.key === playerKey &&
    ['offline', 'ended', 'stalled', 'failed'].includes(playback.phase)
  // Fullscreen and the floating window belong to the player. There it says itself that the stream is over.
  const offline = over && !compact && !full && !inChatWindow && (playback.phase === 'offline' || playback.phase === 'ended' ||
    current?.offline === true || news.stream?.live === false)
  const offlinePage = useOfflineBroadcasts(offline ? channel : undefined)
  const lookAgain = useRef<((byHand?: boolean) => void) | undefined>(undefined)
  useEffect(() => {
    const { stream } = news
    // The new stream can mostly be played within two seconds. Only a list that is not there yet is worth another look.
    if (!over || !stream?.live || stream.tries > 3 || stream.tries && playback.phase !== 'offline') return
    const timer = setTimeout(() => lookAgain.current?.(), 3000 * 2 ** stream.tries++)
    return () => clearTimeout(timer)
  }, [over, news.stream])
  const offlineChannel = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    // Retry automatically only on an observed transition. A stale live
    // listing alongside a 404 must never restart the same lookup in a loop.
    if (offline && channel && offlineChannel.current === channel && current?.offline === false) lookAgain.current?.()
    offlineChannel.current = offline && current?.offline ? channel : undefined
    if (!playerKey) setPlayback({ phase: 'resolving' })
  }, [playerKey, offline, current?.offline])
  const media = useMediaDetails(pageTarget?.kind === 'direct' ? undefined : pageTarget)
  const rail = current?.channels.length ? { ...directory.rail, live: current.channels } : directory.rail
  const match = directory.known.find(row => row.login === channel)
  const extra = current?.profile?.login === channel ? current?.profile : undefined
  const info = watchInfo?.key === pageKey ? watchInfo?.info : undefined
  const [stayed, setStayed] = useState<string>()
  const raid = prefs.raids ? news.raid : undefined
  const saved = selected && archiveLabel?.target.kind === selected.kind &&
    archiveLabel.target.id === selected.id ? archiveLabel : undefined
  const offlineImage = extra?.offlineImage || match?.offlineImage
  const broadcast = watched?.watchStream
  const replay = broadcast?.recording
  const game = extra?.game || info?.game || match?.game
  const details = pageTarget?.kind === 'live' ?
    { ...match, ...info, ...extra, name: extra?.name || info?.name || match?.name || pageTarget.id,
      title: extra?.title || info?.title || match?.title, game,
      gameSlug: extra?.gameSlug || (match?.game === game && match?.gameSlug) ||
        directory.games.find(item => item.name === game)?.slug,
      avatar: extra?.avatar || info?.avatar || match?.avatar, viewers: broadcast?.viewers || info?.viewers || match?.viewers,
      startedAt: broadcast?.startedAt || info?.startedAt || match?.startedAt,
      description: extra?.description || info?.description || match?.description, offlineImage,
      subscribable: extra?.subscribable ?? match?.subscribable ?? (extra?.verified || match?.verified ? true : undefined) }
    : { ...media, ...info, name: info?.name || media?.name, title: info?.title || media?.title || recording?.title || saved?.title,
      game: info?.game || media?.game, gameSlug: media?.gameSlug, avatar: info?.avatar || media?.avatar,
      color: media?.color, login: info?.login || media?.login, verified: info?.verified ?? media?.verified,
      subscribable: media?.subscribable ?? (media?.verified ? true : undefined) }
  const followed = [...rail.following ?? [], ...rail.members?.filter(item => !rail.following?.some(row => row.login === item.login)) ?? []]
  const mediaActions = {
    remember: (entry: LibraryEntry) => {
      if (entry.target.kind !== 'live') setArchiveLabel({ ...entry, target: entry.target, duration: entry.duration ?? '' })
    },
    onDownload: (entry: LibraryEntry) => setDownload({ target: entry.target, title: entry.title }),
  }
  // The mini player has no listing of its own. Keep what the channel page knew for the media controls and shared activity.
  // A stream that ended no longer describes its channel.
  useLayoutEffect(() => {
    if (offline) setWatchInfo(old => old && { ...old,
      info: { ...old.info, title: undefined, game: undefined, viewers: undefined, startedAt: undefined, tags: undefined } })
    else if (pageTarget?.kind === 'live' && extra?.title) setWatchInfo({ key: 'live/' + extra.login, info: extra })
  }, [pageTarget?.kind, extra, offline])
  // A title known from before can belong to an earlier stream. While the listing calls the channel live, only its own title counts.
  const knownTitle = pageTarget?.kind === 'live' && !compact && !current?.offline ? extra?.title : details.title
  usePageDetails(active && !rewind && !knownTitle ? publicTarget : undefined, !!current || !!media, setWatchInfo)
  const named = target ?? publicTarget
  const label = named ? (named.kind === 'video' ? 'Video ' : named.kind === 'clip' ? 'Clip ' : '') + named.id : mediaTitle
  const minimize = target && !archive ? () => {
    setMini(target)
    if (prefs.theater) setPrefs(old => ({ ...old, theater: false }))
    select(lastDirectory.current)
  } : undefined
  const restore = compact ? () => select(route(mini)) : undefined
  const live = !!channel && active && !archive
  const livePage = live || !!rewind || !!(replay && selected?.kind === 'live' && !offline)
  const vodChat = selected?.kind === 'video' && !archive
  const keepChat = !compact || overScreen.enabled
  const overlayChannel = channel ?? (keepChat ? playingChannel : undefined)
  const owner = compact || direct ? undefined : channel && (!archive || rewind) ? channel : details.login
  const coStream = useActiveCoStream(playingChannel, details.startedAt, watched?.coStream)
  const actions = useChannelActions({
    session, login: playingChannel ?? owner, known: directory.isFollowing(playingChannel ?? owner), connecting: chatSignIn.disabled,
    livePlayback: !!playingChannel, mini: compact,
    expire: disconnect, revoke, chat: (!!overlayChannel || vodChat) && !prefs.anonymous,
    subscribable: !chatOnly && details.subscribable,
    hydrate: directory.hydrateAccount,
    record: state => {
      if (!owner) return
      directory.reconcile({ login: owner, name: details.name || owner, avatar: details.avatar,
        title: details.title || '', game: details.game || '', viewers: details.viewers || '',
        live: livePage, thumbnail: '' }, state.following)
    },
  })
  // The last play of a live channel can be days old. Only the mini player, which asks for no details, needs it.
  const previousEntry = publicTarget && recent.find(({ target }) =>
    (compact || target.kind !== 'live') && entryKey(target) === entryKey(publicTarget))
  const broadcaster = playingChannel ?? details.login ?? recording?.channel ?? saved?.channel
  const entry = publicTarget && active && published ? {
    target: publicTarget, title: details.title || previousEntry?.title || details.name || label,
    thumbnail: media?.thumbnail || saved?.thumbnail || previousEntry?.thumbnail || (publicTarget.kind === 'live' ? previewURL(publicTarget.id) : ''),
    avatar: details.avatar || previousEntry?.avatar, name: compact ? previousEntry?.name || details.name : details.name || previousEntry?.name,
    verified: details.verified ?? previousEntry?.verified, channel: broadcaster ?? previousEntry?.channel,
    game: details.game || previousEntry?.game, views: media?.views, date: media?.date,
    duration: media?.duration ? clock(media.duration) : saved?.duration || previousEntry?.duration,
    chapters: media?.chapters ?? saved?.chapters ?? previousEntry?.chapters,
  } : undefined
  const openRange = (initialRange?: SeekWindow) => {
    if (!entry) return
    if (entry.target.kind === 'live') setClipRange({ initialRange })
    if (entry.target.kind === 'video') setDownload({ target: entry.target, title: entry.title, initialRange })
  }
  const playingStream = active && published ? stream : undefined
  const twitchWatch = useTwitchWatch(session, prefs.anonymous, watch.party, {
    channel: playingChannel, video: playerVideo, stream: selected?.kind === 'live' ? playingStream : undefined,
    audio, suspended: leaving || !!stories,
  })
  // Its times count in this stream only, whoever is signed in.
  useLayoutEffect(() => setClipRange(undefined), [hash, playingStream?.live])
  const chatVisible = full ? prefs.fullscreenChat : showChat
  const showRoom = (visible: boolean) => {
    if (full) updateChat({ fullscreenChat: visible })
    else updateShowChat(visible)
  }
  const changingSource = !!channel && (playback.phase === 'resolving' || playback.phase === 'loading' || playback.key !== playerKey)
  const theaterDetails = prefs.theater && !full && (active && published || changingSource) && publicTarget && publicTarget.kind !== 'clip'
  useLayoutEffect(() => setShowDetails(false), [pageKey, prefs.theater, full])
  const extras = useWatchRoom({
    target: publicTarget, currentChannel: rewind?.id, entry, details, video: playerVideo, stream: playingStream, board, compact, session, select,
    channels: [...followed, ...rail.live ?? []], coStream, together,
    badge: <>
      <PartyBadge watch={watch} sharing={sharing} />
      {twitchWatch.enabled && session && playerVideo && selected?.kind === 'live' &&
        <TwitchWatch key={selected.id} session={session} counter={twitchWatch.counter}
          game={details.game} showing={!!drops} open={() => openDrops()} />}
      {theaterDetails && <button type="button" aria-label="Channel details" title="Channel details" aria-expanded={showDetails}
        onClick={() => setShowDetails(value => !value)}><Info size={17} /></button>}
    </>,
    starting: playback.phase === 'resolving' || playback.phase === 'loading',
    sync: prefs.sync, openRange, showChat: () => { if (!chatVisible) showRoom(true) },
    openSettings: () => setPanel('Playback'),
  })
  const currentDownload = download && download.target.kind === 'video' && download.target.id === entry?.target.id &&
    entry.target.kind === 'video' && !download.archive
  const channelInfo = (overlay: boolean) => pageTarget && <ChannelInfo details={details} label={label} live={livePage}
    overlay={overlay} secondary={prefs.theater && !overlay && (!theaterDetails || showDetails)}
    closeOverlay={() => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      setPrefs(old => ({ ...old, theater: false }))
    }}
    coStream={coStream} together={together}
    openRange={entry && entry.target.kind !== 'clip' ? () => openRange() : undefined}
    entry={entry}
    target={pageTarget.kind === 'direct' ? undefined : pageTarget}
    chat={channel || vodChat ? { shown: showChat, toggle: () => updateShowChat(!showChat) } : undefined}
    shareAt={pageTarget.kind === 'video' && !archive ? () =>
      playerVideo && Number.isFinite(playerVideo.currentTime) ? Math.floor(playerVideo.currentTime) : 0 : undefined}
    onDownload={publicTarget ? () => setDownload({ target: publicTarget, title: details.title || details.name || label }) : undefined}
    actions={actions} signIn={() => chatSignIn.onClick()} purchase={openPurchase}>
    {archive && !rewind && (overlay || !prefs.theater) && <button class="primary" onClick={returnLive}>Return to live</button>}
  </ChannelInfo>
  useLayoutEffect(() => {
    const change = () => {
      const value = browserRoute()
      // One history traversal can fire both events. Avoid resetting a player twice.
      if (selectedRoute.current === value) return
      selectedRoute.current = value
      const next = viewOf(value)
      const media = playable.current
      if (!next && !sectionOf(value)) setMini(undefined)
      else if (keepPlaying && next?.kind !== 'home' && media && !media.video.paused && !media.video.ended) {
        setMini(media.target)
        setPrefs(old => old.theater ? { ...old, theater: false } : old)
      }
      setDirect(undefined)
      setRecording(undefined)
      setHash(value)
      window.scrollTo(0, 0)
      setError('')
    }
    const openChannel = (event: MouseEvent) => {
      if (stored.current.closeMiniOnHome && !document.pictureInPictureElement && !inChatWindow &&
        !event.defaultPrevented && !event.button && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey &&
        event.target instanceof Element && event.target.closest('.topbar a.brand')) setMini(undefined)
      const next = clickedChannel(event)
      if (!next) return
      event.preventDefault()
      if (route(next) === selectedRoute.current) return returnLive()
      history.pushState(null, '', '/' + next.id)
      change()
    }
    window.addEventListener('hashchange', change)
    window.addEventListener('popstate', change)
    document.addEventListener('click', openChannel)
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('popstate', change)
      document.removeEventListener('click', openChannel)
    }
  }, [keepPlaying, inChatWindow])
  const recordingTitle = target?.kind === 'video' ? media?.title || details.title : undefined
  useLayoutEffect(() => {
    if (view || section) lastDirectory.current = hash || '#/'
    const title = chatOnly ? '#' + chatOnly + ' chat' : direct ? mediaTitle : target ? recordingTitle || target.id :
      section?.kind === 'drops' ? 'Drops & Rewards' : library ? 'Library' : creator
    document.title = title ? title + ' · Tally' : 'Tally'
  }, [hash, direct, recordingTitle])
  // A manual theater toggle lasts for this selection, including seeks and reconnects.
  useLayoutEffect(() => {
    if (pageKey) setPrefs(old => old.theater === old.autoTheater ? old : { ...old, theater: old.autoTheater })
  }, [pageKey])
  const openArchive = (archive: CdnArchive) => {
    leavePublicRoute()
    selectedRoute.current = ''
    setHash('')
    setMini(undefined)
    setRecording(undefined)
    setDirect(old => ({
      kind: 'direct',
      source: {
        type: 'hls',
        url: recordingRoot + 'archive.m3u8',
        recordingMaster: archive.playbackMaster,
        cdnArchive: true,
      },
      sequence: (old?.sequence ?? 0) + 1,
    }))
    setError('')
  }
  const open = (input: string) => {
    const campaign = dropsLink(input)
    if (campaign) {
      if (!session) return setError('Sign in to Twitch to see Drops.')
      setError('')
      return typeof campaign === 'object' ? openDrops(campaign.id) : select(dropsRoute(campaign))
    }
    const next = targetOf(input)
    if (next) select(route(next))
    else if (input && input.length <= 100 && !/[:/?&=]/.test(input)) select(searchLink(input))
    else {
      const source = sourceLink(input.trim())
      if (!source) return setError('Enter a channel, Twitch link, or HTTPS media link.')
      // A return from private playback can restore the last channel, never the direct URL.
      leavePublicRoute()
      selectedRoute.current = ''
      setHash('')
      setMini(undefined)
      setRecording(undefined)
      setDirect(old => ({ kind: 'direct', source, sequence: (old?.sequence ?? 0) + 1 }))
    }
    setError('')
  }
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = light ? 'light' : 'dark'
  }, [light])
  const sync = useSettingsSync(stored, next => {
    const before = stored.current
    stored.current = next
    setLight(next.light)
    setKeepPlaying(next.keepPlaying)
    setActivity(activityOf(next))
    setAutoMusic(next.autoMusic)
    setDock(next.dock)
    setCloseMiniOnHome(next.closeMiniOnHome)
    setLowLatency(next.lowLatency)
    setPreviews(next.previews)
    setShowChat(next.showChat)
    setOverScreen(next.overScreen)
    setAmbient(next.ambient)
    setQuality(next.quality)
    setPlaybackRate(next.playbackRate)
    setRailOrder(next.railOrder)
    setPrefs(old => ({ ...next.chat, trackedUsers: old.trackedUsers, theater: old.theater }))
    if (before.volume !== next.volume || before.muted !== next.muted || before.audible !== next.audible) {
      audio.sync(next, playerVideo)
    }
  })
  useEffect(() => {
    const changed = () => setFull(!!document.fullscreenElement?.matches('.player'))
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  useLayoutEffect(() => {
    if (prefs.theater) {
      window.scrollTo(0, 0)
      return () => window.scrollTo(0, 0)
    }
  }, [prefs.theater, pageKey])
  useLayoutEffect(() => {
    if (!selected || compact) return
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || document.activeElement?.closest('dialog') ||
        document.querySelector('dialog[open], .player-settings, .music-panel, .chat-panel, .emote-picker, .flyout') ||
        (event.target as Element)?.closest?.(TEXT_FIELDS)) return
      if (event.key === 'Escape') {
        if (!prefs.theater || document.fullscreenElement) return
        event.preventDefault()
        setPrefs(old => ({ ...old, theater: false }))
      } else if (event.code === 'KeyT' && !event.shiftKey && !event.repeat && !document.fullscreenElement &&
        (event.altKey || !(event.target as Element)?.closest?.('.chat'))) {
        event.preventDefault()
        setPrefs(old => ({ ...old, theater: !old.theater }))
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [!!selected, compact, prefs.theater])
  const openOverlay = (channel || vodChat) && !compact && !chatOnly ? () => setEditingOverlay(true) : undefined
  const canPreview = previews.enabled && !feed.reduce && !compact && !full && !stories && !chatSignIn.disabled &&
    !panel && !purchase && !drops && !editingOverlay && !download && !clipRange
  // Until the account's settings are read, this device's own copy can be older.
  const settled = sync.state !== 'checking' && sync.state !== 'locked'
  const bonuses = useBonusSession(session, prefs.autoClaim && !prefs.anonymous && settled)
  const liveChat = selected?.kind === 'live'
  const allowOverlay = active && !stories && !purchase && !leaving
  const projection = overScreen.enabled && allowOverlay && playerVideo
    ? { settings: overScreen, video: playerVideo, broadcaster: owner ?? overlayChannel ?? details.login } : undefined
  const room = {
    ...extras.room, hidden: compact || !chatVisible, fullscreen: full && chatVisible ? document.fullscreenElement : undefined, projection,
    resize: { width: prefs.columnWidth, change: (columnWidth: number) => updateChat({ columnWidth }) },
    overlay: openOverlay && { enabled: overScreen.enabled, toggle: () => updateOverlay({ enabled: !overScreen.enabled }), open: openOverlay },
  }
  const streamChat = overlayChannel && <Chat key={overlayChannel} login={overlayChannel} session={session} signIn={chatSignIn} bonuses={bonuses}
    shared={together?.shared}
    dockDraft={pageTarget?.kind === 'live' ? dockDraft : undefined}
    stream={liveChat ? playingStream : undefined} room={chatOnly ? undefined : room}
    liveVideo={liveChat && allowOverlay && (projection || chatVisible && !compact) ? playerVideo : undefined}
    avatar={directory.avatar} snapshot={actions.chatData} blocked={actions.blocked} saveChat={actions.saveChat} onFollowed={chatOnly ? undefined : directory.hydrateAccount}
    buyBits={session ? () => openPurchase({ kind: 'bits' }) : undefined}
    badges={watched?.badges} hide={chatOnly ? undefined : () => showRoom(false)} prefs={prefs} change={updateChat} />
  const payment = session && purchase?.owner === session && <PurchaseDialog session={session} intent={purchase.intent}
    onGuest={() => {
      setPurchase(undefined)
      reSignIn()
    }}
    close={opened => {
      const refresh = purchase.intent.kind === 'bits' || purchase.intent.kind === 'subscribe'
      setPurchase(undefined)
      if (opened && refresh && owner && actions.signed) actions.run('read', true)
    }} />
  if (chatOnly) return <main class="standalone-chat">{streamChat}{prompt}{payment}</main>
  return <>
    <Header view={view} library={library} show={setPanel} searchTick={search}
      started={followed.some(row => row.live && directory.started?.includes(row.login) && !hidden.includes(row.login))} loading={directory.loadingLists} connected={!!session} avatar={directory.avatar} logOut={() => void logOut()} leaving={leaving} openStories={openStories} openBits={() => openPurchase({ kind: 'bits' })}
      openDrops={() => openDrops()}
      known={[...directory.known, ...current?.channels ?? []]} games={directory.games} open={open} remember={mediaActions.remember}
      keepPlaying={keepPlaying} togglePlaying={() => updateKeepPlaying(!keepPlaying)}
      light={light} toggleTheme={toggleTheme}>
      <Together target={publicTarget} page={pasted ? undefined : publicPage} here={pageKey} surface={compact ? null : videoWrap} watch={watch} invite={invite}
        activity={activity} settled={settled} setActivity={updateActivity}
        messages={overScreen} allowOverlay={allowOverlay}
        sharing={setSharing}
        video={publicTarget ? playerVideo : undefined}
        activityInfo={publicPage ? {
          title: details.title || label,
          name: details.name,
          game: details.game,
          image: publicPage.kind === 'live' ? previewURL(publicPage.id) : undefined,
          avatar: details.avatar,
        } : undefined} />
      {controls}
    </Header>
    {session && drops?.owner === session && <DropsDialog session={session} view={drops.view}
      close={() => setDrops(undefined)} signIn={() => { setDrops(undefined); reSignIn() }} />}
    {panel && <Settings page={panel} show={setPanel} sync={{ ...sync, retry: () => void sync.retry()?.then(refreshLibrary) }} prefs={prefs} change={updateChat} light={light} toggleTheme={toggleTheme}
      activity={activity} setActivity={updateActivity} twitchWatch={twitchWatch}
      previews={previews} setPreviews={updatePreviews}
      keepPlaying={keepPlaying} togglePlaying={() => updateKeepPlaying(!keepPlaying)} ambient={ambient} setAmbient={updateAmbient}
      closeMiniOnHome={closeMiniOnHome} toggleCloseMini={() => {
        setCloseMiniOnHome(!closeMiniOnHome)
        persist({ closeMiniOnHome: !closeMiniOnHome })
      }}
      quality={quality} setQuality={updateQuality} playing={!compact && active ? playerVideo : undefined}
      openChat={!compact && (channel || vodChat) ? extras.openChat : undefined}
      channels={followed.filter(row => !hidden.includes(row.login))} connected={!!session} />}
    {editingOverlay && openOverlay && <OverlaySettings settings={overScreen} update={updateOverlay} close={() => setEditingOverlay(false)} />}
    {prompt}
    {session && stories === session && <StoryViewer session={session} main={playerVideo} close={() => {
      setStories(undefined)
      directory.clearStoryHint()
    }} />}
    {payment}
    {download && <DownloadDialog key={download.archive ? 'archive/' + download.archive.location.folder : download.target.kind + '/' + download.target.id}
      target={download.target} archive={download.archive} title={download.title} initialRange={download.initialRange}
      video={currentDownload ? playerVideo : undefined} storyboard={currentDownload ? board : undefined}
      {...(currentDownload && extras.range)}
      currentTime={download.target.kind === 'video' && selected?.kind === 'video' && selected.id === download.target.id && playerVideo
        ? () => Number.isFinite(playerVideo.currentTime) ? Math.floor(playerVideo.currentTime) : 0 : undefined}
      close={() => setDownload(undefined)} />}
    {clipRange && playerVideo && playingStream?.live && <LiveRangeDialog video={playerVideo} stream={playingStream}
      title={entry?.title} initialRange={clipRange.initialRange} close={() => setClipRange(undefined)} {...extras.range}
      signIn={session ? undefined : chatSignIn} makeClip={moment => {
        setClipRange(undefined)
        if (session && entry) setTwitchClip({ session, login: entry.target.id, title: entry.title, moment })
      }} />}
    {clipping && <TwitchClipDialog {...clipping} audio={audio} main={playerVideo} close={() => setTwitchClip(undefined)} />}
    <DirectoryPreviews enabled={canPreview} options={previews} update={updatePreviews} audio={audio} main={playerVideo}>
    <div class="layout">
      {hash !== '#/privacy' && <Rail loading={directory.loadingLists} connected={!!session} current={target} currentProfile={extra}
        groups={groups} theater={!!selected && prefs.theater} surface={selected && !compact ? videoWrap : null}
        openStories={openStories} stories={directory.stories}
        followOrder={railOrder} onFollowOrder={updateRailOrder}
        lists={rail} reselect={archive ? returnLive : undefined} />}
      <div class="content" style={compact && view?.kind === 'clips' ? {
        '--clips-left': dock && dock.x < .5 ? dock.width + 16 + 'px' : '0px',
        '--clips-right': !dock || dock.x >= .5 ? (dock ?? defaultDock).width + 16 + 'px' : '0px',
      } : undefined}>
          {library ? <SavedLibrary tab={section.tab} session={session} restoring={restoring} expire={disconnect} revoke={revoke}
            moments={extras.marks} {...mediaActions} /> :
            section?.kind === 'creator' ? <CreatorPage key={section.login} login={section.login} tab={section.tab}
              profile={current?.profile} broadcast={current?.watchStream} offline={current?.offline} session={session}
              directory={directory} expire={disconnect} revoke={revoke}
              signIn={chatSignIn.onClick} connecting={chatSignIn.disabled} purchase={openPurchase} {...mediaActions} /> :
            section?.kind === 'drops' ? <DropsPage key={hash} tab={section.tab} id={section.tab === 'campaigns' ? section.id : undefined}
              session={session} restoring={restoring} signIn={chatSignIn} reconnect={reSignIn} select={openDrops} /> :
            view?.kind === 'clips' ? <CreatorClips key={view.tab} tab={view.tab} session={session} signIn={chatSignIn} restoring={restoring} /> :
            view?.kind === 'following' ? session || restoring ?
            <Following session={session} expire={disconnect} revoke={revoke} openStories={openStories} key={view.tab} tab={view.tab} directory={directory} remember={setArchiveLabel}
              onDownload={(item, title) => setDownload({ target: item.target, title })} /> : <main class="directory">
            <h1>Following</h1>
            <button class="primary" {...chatSignIn}>Sign in to see followed channels</button>
          </main> : view && <Explore key={hash} openSearch={() => setSearch(n => n + 1)} view={view} directory={directory}
            remember={mediaActions.remember} />}
        {selected && <div ref={watchPage} class={watchClass} role={compact ? 'complementary' : 'main'} aria-label={compact ? 'Mini player' : undefined}>
          <article>
            <div class="video-wrap" ref={setVideoWrap}>
              {offline && <OfflineHero key={selected.id} login={selected.id} name={details.name || selected.id}
                banner={extra?.banner} fallback={offlineImage} latest={offlinePage?.items[0]}
                remember={setArchiveLabel} retry={() => lookAgain.current?.(true)} raid={raid} />}
              <Player target={selected} resume={seconds} offline={offline} again={lookAgain} onPublished={setPublished} onStream={setStream} onStoryboard={setBoard}
                channelLogin={broadcaster}
                watchTools={extras.tools && { ...extras.tools,
                  archive: live && replay ? { ...replay, open: seconds => setRecording({
                    currentBroadcast: true,
                    target: { kind: 'video', id: replay.id, seconds },
                    title: details.title || label, thumbnail: '', duration: clock(replay.seconds),
                  }) } : undefined,
                }} page={pageKey} backToLive={rewind ? returnLive : undefined}
                party={watch.party} audio={audio} storiesOpen={!!stories}
                recorded={!!replay}
                subscriber={actions.subscribed && playingChannel ? session : undefined}
                checkingSubscription={!!playingChannel && (restoring || !!session && !actions.subChecked && details.subscribable !== false)}
                recordingSession={selected.kind === 'video' ? session : undefined} restoring={restoring}
                chapters={selected.kind === 'video' ? media?.chapters : undefined}
                signInForRecording={chatSignIn.disabled ? undefined : chatSignIn.onClick}
                storyboardUrl={selected.kind === 'video' && !archive ? media?.storyboardUrl : undefined}
                mediaMeta={selected.kind !== 'direct' ? {
                  title: details.title || label,
                  artist: details.name || owner || 'Tally',
                  album: details.game || 'Twitch',
                  artwork: details.avatar,
                } : undefined}
                ambient={compact || inChatWindow ? ambientDefaults : ambient} onAmbient={updateAmbient}
                minimize={minimize} restore={restore}
                lowLatency={lowLatency} onLowLatency={updateLowLatency}
                autoMusic={settled && autoMusic}
                onAutoMusic={autoMusic => { setAutoMusic(autoMusic); persist({ autoMusic }) }}
                preferredQuality={quality} onQuality={updateQuality}
                playbackRate={playbackRate} onPlaybackRate={updatePlaybackRate}
                onPhase={(phase, restricted, pasted) => setPlayback({ key: playerKey, phase, restricted, pasted })} onVideo={setPlayerVideo}
                keepPlaying={keepPlaying} onKeepPlaying={updateKeepPlaying}
                handoff={video => { playable.current = video && target ? { video, target } : undefined }}
                prefs={prefs} change={updateChat}
                openOverlay={openOverlay}
                onChatWindow={projection && (overlayChannel || vodChat) ? setFloatingVideo : undefined}
                fullscreenChat={full && (channel || vodChat) ? { shown: chatVisible, toggle: () => {
                  if (!chatVisible) room.select('chat')
                  showRoom(!chatVisible)
                } } : undefined}
                details={info => { if (!rewind) setWatchInfo({ key: pageKey!, info }) }}
                activity={active => setPlaying(active ? playerKey : undefined)}
                overlay={!compact && <>
                  {(full || prefs.theater && (!theaterDetails || showDetails)) && channelInfo(true)}
                  {raid && (over || raid.id !== stayed) &&
                    <RaidCard raid={raid} stay={over ? undefined : () => setStayed(raid.id)} />}
                </>} />
              {(channel || vodChat) && !compact && !showChat && <button type="button" class="icon-button show-chat" title="Show chat"
                aria-label="Show chat" onClick={() => updateShowChat(true)}><PanelRightOpen size={19} /></button>}
              {prefs.theater && !active && <button type="button" class="icon-button exit-theater" title="Exit theater"
                aria-label="Exit theater" onClick={() => setPrefs(old => ({ ...old, theater: false }))}><X size={20} /></button>}
            </div>
            {!compact && <>
              {!full && channelInfo(false)}
              {recording && !rewind && <div class="recording">
                <p>Recording · {recording.title || recording.target.id}</p>
                <div class="tabs">{[30, 300].map(back => {
                  const position = recordingPosition(recording, back)
                  return position && <button key={back} onClick={() => setRecording({ ...recording, target: position })}>
                    {back === 30 ? 'Last 30 seconds' : 'Last 5 minutes'}
                  </button>
                })}</div>
              </div>}
              {!offline && extras.index}
                {owner && !channel && publicTarget && <CreatorShelf key={owner} login={owner} name={details.name || owner}
                  avatar={details.avatar} verified={details.verified} kind="videos" exclude={publicTarget.id} {...mediaActions} />}
                {channel && <Broadcasts key={channel + (session ? '/account' : '')} select={item =>
                  setRecording(item.target.kind === 'video' && item.target.id === replay?.id ? { ...item, currentBroadcast: true } : item)} remember={setArchiveLabel}
                  session={session} expire={disconnect} login={channel}
                  onDownload={(item, title) => setDownload({ target: item.target, title })}
                  onPlayArchive={openArchive}
                  onDownloadArchive={(archive, title) => setDownload({ target: { kind: 'video', id: 'archive', seconds: 0 }, archive, title })}
                  initial={offlinePage} autoOpen={offline && !session && !!offlinePage} />}
              {channel && <ChannelAbout login={channel} name={details.name || channel}
                description={details.description} verified={details.verified} session={session} />}
            </>}
          </article>
          {streamChat}
          {compact && restore && <MiniDock root={watchPage} layout={dock} change={value => {
            const next = dockPreference(value)
            setDock(next)
            persist({ dock: next })
          }} live={mini.kind === 'live'} restore={restore} close={() => setMini(undefined)}
            title={entry?.title || info?.title || details.name || mini.id}
            byline={entry?.name || info?.name || (mini.kind === 'live' ? mini.id : mini.kind === 'clip' ? 'Clip' : 'Past broadcast')} />}
          {!channel && vodChat && keepChat && <VodChat key={selected.id} videoId={selected.id} ownerId={media?.ownerId}
            login={details.login} room={room} stream={playingStream}
            initialOffset={seconds ?? (target?.kind === 'video' ? target.seconds : 0)}
            video={playerVideo} badges={media?.badges} hide={() => showRoom(false)} prefs={prefs} blocked={actions.blocked} change={updateChat} />}
        </div>}
        {hash === '#/privacy' && <Privacy />}
        {!view && !section && !selected && hash !== '#/privacy' && <main class="home">
          {hash === '#/choose-twitch' ? <WebsiteChoices choose={next => {
            selectedRoute.current = next
            setHash(next)
          }} /> : <h1>Link unavailable</h1>}
          <OriginalLink />
          <a href="#/">Open a channel</a>
        </main>}
      </div>
    </div>
    </DirectoryPreviews>
    <ChannelCards key={hash} own={creator} playing={target} />
    {!(selected && prefs.theater) && <PhoneNav view={view} library={library} watching={!!selected && !compact}
      watch={publicTarget ? route(publicTarget) : recent[0] ? route(recent[0].target) : undefined} />}
    {error && <div role="alert">{error}</div>}
  </>
}

const mount = () => render(<App />, document.getElementById('app')!)
const opening = openWebsiteEntry()
if (opening) void opening.then(mount, mount)
else mount()
