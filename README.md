# Tally

[Tally](https://tally.fkn.app) is a Twitch client for the browser and FKN. Open it on [FKN](https://fkn.app/app/npm:@banou/tally) or use the [website](https://tally.fkn.app).

**Click a live channel, recording or clip to start watching.** Tally loads public Twitch video through FKN and plays it in the page. If the browser blocks autoplay with sound, Tally starts muted. Use the speaker button to unmute.

## Run locally

Use Node 24 with npm. Run `npm ci`, then `npm run dev`. Open http://localhost:4567 and click a live channel or enter its name or Twitch link. No developer account or media origin is required for public live playback.

## Find a stream

Home, Browse, public search and public channel pages work as a guest. A channel has a short address such as [tally.fkn.app/drunge_](https://tally.fkn.app/drunge_). Existing channel fragments still work. Watch Together and the packaged app keep using internal fragments.

- On **Home**, **Following** and offline channel pages, the featured video previews automatically when visible. Select **Pause preview** to stop it. With reduced motion or data saving, select **Play preview** to start it. On Home you can also use the arrows or swipe to change channels.
- Rest the mouse on a live or recorded video’s thumbnail or title to preview it. Move away to restore the featured preview. Click to watch. A manually playing feature or an open mini player takes priority.
- Previews start muted. Hover over the speaker to adjust the slider, or scroll over it to see the volume percentage. On narrow cards the slider opens sideways to leave the LIVE badge clear. Tally remembers preview volume and mute separately from the main player. In **Settings** > **Playback**, use **Sound on previews**, turn off **Autoplay featured previews** to keep only hover and manual previews, or turn off **Play previews while browsing** to disable all previews.
- Live cards and featured previews request Twitch’s animated thumbnail feed. Tally starts with the highest available preview up to 360p and checks each playlist update for live video. If a quality includes a commercial or unmarked segment, Tally tries the next lower preview quality. If none qualifies, the thumbnail stays still and the link still opens the channel.
- Recording previews start at the saved position when available. Tally picks a public video size that fits the card and screen density, up to 480p. Hovering leaves watch history, progress and playback settings alone. If no small public video is available, click the card to open the recording.
- In **Browse**, filter category artwork by name, type or tag. Sort by audience or name. **Smaller live rooms** has its own list of channels with fewer than 2500 viewers. **Follow category** adds a local favorite to this tab. Open **Live Channels** for all public streams.
- On **Live Channels** or a game page, open **Language** and search by English or native name. Pick one or more broadcast languages or choose **All languages** to clear the filter. The selection stays in this tab while you browse.
- Press **/** to search. Suggestions come from cards, bookmarks and recordings already in the tab. Use the arrow keys and Enter to open a suggestion. Select **Search for** to separate live rooms, channels, categories and videos. Video matches include available recordings from the first two public channel results. If Twitch search is unavailable, **Limited results** combines matches from the public directory, the exact public channel you typed, and recordings already in your tab. Use **Retry search** to request the full list again. A pasted channel name or Twitch link opens the player.
- Select a creator’s name to open their profile with **Home**, **Videos**, **Clips**, **Schedule** and **About**. During a live stream, **Recent broadcasts** and **Clips** load on request. **Watch with live chat** keeps the channel’s conversation beside a recording.
- **Schedule** shows the week in local time. Pick a date or move between weeks with the arrows. **Today** returns to the current week. A live card fills as its scheduled time passes. Select it to watch, or use the bell on a future stream to set a reminder.
- Offline channels show their banner and latest available broadcast. Open the replay or check **Schedule**. **Retry live** checks the stream again without clearing chat. The player also returns if the channel refresh detects a new stream.
- A verified marker belongs to the creator. When Twitch confirms a co-stream, open the audience count to see the main broadcaster and up to five co-streamers. The displayed total is the organizer’s combined audience.
- Scroll to **About** for the follower total, social profiles and cards in the creator’s order. The framed app lets you copy supported profile links. Public panels stay visible even when a broadcast carries a mature label. Tally can display standalone art without activating an unknown link. Choose **Load widget** to open an interactive Twitch extension in its card.

Tally reads public directory data, badges and images directly from Twitch in the browser. The current channel refreshes while the tab is visible. Home and the sidebar only list channels from the directory or the viewer’s own lists. If a live shelf fails, Home keeps available categories and offers Retry.

## Connect Twitch

Choose **Log In**, **Sign Up** or **Sign in to chat**. With the FKN extension, Tally uses [`attachFrame`](https://docs.fkn.dev/guides/frames/) with `cookies: 'native'` to check for an existing Twitch session in your browser. If **Check sign-in** still shows you as signed out, choose **Log in on Twitch** and return to Tally after signing in. Tally checks again and closes its dialog when it sees your account.

On FKN Desktop or without the extension, Twitch’s form opens through FKN’s cloud with `cookies: 'persistent'`. Finish in the form inside Tally. Twitch’s cookies stay in FKN’s jar in this browser, which other fkn.app apps share. A saved connection rechecks the same path on reload and never switches to the other one by itself. If Desktop previously showed **Twitch access declined**, log in once in the updated app.

Twitch handles account requests inside its own pages. Tally never reads or stores your password, browser cookies or account tokens. With permission, Tally reads your profile image, visible directory cards, follow status, notification preference and the balances displayed in chat. Your account lists stay in memory. After sign-in, Tally remembers one preference in this browser and checks Twitch when you open a new tab or reload. If local storage is blocked, the preference lasts only in that tab. **Log Out** signs Tally out of Twitch, then clears the preference and account lists across Tally tabs. After a sign-in with the FKN extension, that is Twitch’s own Log Out. It asks your permission first and changes nothing if you decline. twitch.tv tabs in the same browser that share the session are logged out too. After a cloud sign-in, even if you have installed the extension since, Tally removes Twitch’s cookies from FKN’s jar, which signs other fkn.app apps out of Twitch too. Twitch is not told, so that session stays valid at Twitch until it lapses, and twitch.tv in the browser stays as it was. If Twitch’s session expires, Tally only clears its own state.

### Following

- **Overview** pairs one featured stream with **Continue watching**. The live grid fills up to two rows when enough channels are available. Use **Show more** to see the rest. **Customize** controls the resume shelf, viewer counts and interest filters.
- **Live** combines language and interest filters, grid or list view, and sorting by pinned order, audience size or name. The sidebar has its own sort control. Hover over another live channel to preview it. Its speaker and slider use the preview sound setting. While you hear the preview, Tally silences the main player without pausing it. Muting the preview or moving away restores the previous sound. Keyboard focus shows stream details.
- One button cycles from names to avatars, then hides the sidebar and brings it back. It stays inside the sidebar until you hide it, then moves to the top left of the player. Theater starts with the sidebar hidden and remembers its own width. The short code at the bottom identifies the build.
- **Videos** separates Continue watching from Latest videos. Use the close button beside Continue watching to hide that shelf, or **Show Continue watching** to bring it back without losing progress. When Twitch displays a percentage and duration, clicking the thumbnail resumes at an approximate position. Use the card menu to start from the beginning or copy a link without that progress.
- Switch from **Grid** to **Timeline** to group loaded recordings by publication day in your time zone. The view choice follows you through Following, channel Videos, Recent broadcasts, video search results, Continue and Watch later in the current tab. Each list has its own search, date range and newest or oldest first order. An **Estimated** label means Twitch supplied a relative time. Undated recordings appear last when no dates are selected.
- **Categories** includes Twitch follows and categories selected in this tab. **Channels** lets you search, pin, move, hide or restore channels and manage their alerts. Choose how many channels fit per row and how many rows to show at once. Leave Rows blank for all loaded channels. Hiding only affects your feed. Unfollowing requires confirmation. **Show more** reads the next available batch.

Choose **Open stories** in the sidebar or user menu to open the connected viewer in Tally. This requests permission to open Stories on your Following page. Twitch handles the stories and their read state. A no-new-stories hint still lets you open available stories. Closing the viewer restores the original stream’s audio setting.

Choose **My clips** from the user menu to see clips you created or clips of your channel. Tally requests access to the Creator Dashboard only for these lists. **Download** checks the selected clip’s available formats. Choosing a format uses Twitch’s own download link in the browser. Cancel or press **Escape** to close the options.

On a channel, the filled heart means you already follow it. Tally checks that specific channel even when it is missing from the first page of your list. If the check fails, **Retry** checks again. **More channel options** also lets you refresh the status. The signed-in sidebar starts collapsed while watching.

- Choose **Follow** to follow a channel. Pressing the filled heart asks you to confirm before unfollowing.
- Use the bell to select **Personalized**, **Always**, **Go Live Only** or **Off**. Tally requests permission for the relevant interaction and checks the channel's updated controls before showing the change.
- On Partner and Affiliate channels, **Subscribe** opens the subscription, gift and Bits options. **Subscribed** offers management after Twitch confirms the subscription. Tally refreshes the status when checkout closes. Twitch handles payment details directly. Anonymous chat hides the balances.

## Library and settings

- [Library](https://tally.fkn.app/#/library) groups unfinished recordings, **Watch later**, **Moments**, saved **Clips** and **History**. Save from a card without starting playback. Removing an item from Continue leaves History and Twitch progress alone.
- Use **Chapters** on a recording card to open a specific chapter without changing the card’s resume link. The menu shows the category cover when Twitch provides one. Public lists include the chapters. For cards in a connected directory, Tally loads them when you open the menu.
- Press **B** to name a moment. Select **Moments** for your markers and any chapters Twitch provides. Live markers depend on the available video window. When a moment expires, its label stays until you remove it.
- Use the scissors or **Player settings** > **Advanced** to select a range. Drag the handles, enter times, or use one-second adjustments and presets. Preview uses the current player and stops at the end. A recording can show an estimated size at the selected quality. A live selection uses only the current buffer. Saving a selection creates a private marker.
- Open **Settings** from the top bar or user menu. Playback, Chat, Following and Appearance share the controls in the rest of Tally. Chat settings open inside the current conversation while watching.

Bookmarks, moments, local history, reminders, pinned and hidden channels and category choices clear on reload or sign-out. Tally stores up to 100 recent plays and 200 saved moments in memory. Pasted private media links never enter the Library.

## Settings sync

Tally syncs playback and preview preferences, theme, feed layout, quick filters, sidebar order, chat settings and over-screen messages through your FKN account. Open **Settings** > **Appearance** to connect FKN, unlock storage or sync immediately. Signing in to Twitch is separate.

The first sync uses the settings saved on this device if the account has no copy. Tally checks for changes when you return to the tab and once a minute while it is visible. Concurrent edits to different options merge. Changes made while the account is temporarily unreachable stay in the open tab for retry. Guest settings stay in this browser.

Only Tally preferences go in the encrypted file `settings/v1/settings.json`. Twitch sessions, tracked usernames, chat drafts, account lists, watch history and media URLs are excluded. Temporary playback adjustments such as live catch-up never change the saved speed.

## Playback

- During a co-stream or **Streaming Together** session, press **S** to switch between live participants. **Keep the same delay** carries a broadcast time over only when both players can place that exact instant. **Back** returns to the previous room.
- A second avatar in the sidebar marks a collaboration. Open **Streaming Together** below the video to see the participants. **Shared Chat** above the messages lists which of those channels are sharing chat.
- Select the resolution in the player to switch between available qualities or return to **Auto**. Select **LIVE** to check the available rewind window.

- After a brief interruption leaves you less than five seconds behind the selected live point, Tally plays at 1.05× until it catches up. It waits for enough buffered video and keeps normal speed for longer rewinds. During a break, automatic catch-up pauses if the live preview has less than two seconds buffered and can resume once it has three. Watch Together manages its own timing. Catch-up never changes the saved speed for recordings or clips.
- Opening a channel from Browse, Following, search, the sidebar or a direct channel link starts playback. Selecting the same channel while watching a recording with live chat returns to live and keeps chat connected.
- Tally retries a temporary lookup failure once. If a live playlist stops advancing and playback runs out of video, Tally refreshes the stream once. An unchanged stream, offline channel or access refusal keeps chat open and offers **Retry**. When a broadcast finishes, **Stream ended** replaces the last frame.
- Tally uses [FKN fetch](https://docs.fkn.dev/guides/fetch/) for watch metadata, posters, playlists, segments and MP4 ranges. FKN uses the browser extension when available and otherwise its cloud transport. Media requests omit account credentials. The browser video element receives only a local object URL.
- The HLS engine and its worker load on demand. Live controls cover the continuous playlist and can reach up to a minute back using video still buffered and seekable in the browser. Rewind moves back up to ten seconds per click. **Go live** catches up and resumes. Pause stops new segment reads once the frame is available. Live playlists keep updating. If a long pause leaves a gap, **Play** resumes at the earliest available segment.
- The controls appear over the picture just above the timeline. The picture and channel details stay in place as the controls fade. Move the pointer inside the player or tap the picture to show them. They fade after two seconds without movement, leaving a thin progress line. Keyboard focus, dragging and open menus keep the controls available. Drag along the timeline to preview a time, then release to seek once or press **Escape** to cancel.
- Hover over the timeline to preview a frame. Pull up from it to open the filmstrip, then pick a frame or drag the strip sideways for a finer seek. With the slider focused, press **Up** to open the filmstrip, **Left** or **Right** to move one second, **Enter** to seek and **Escape** to cancel. Recordings use Twitch’s published thumbnails. Live rewind samples up to six minutes of pictures already played in this tab, discards them on channel change and shows just the time where no image is available.
- On recordings, the left and right arrows jump 15 seconds. **J** and **L** jump 10 seconds. Opening another timestamp in the same recording, including with Back and Forward, reuses the active player. Refreshing resumes the recording from the time kept in that browser history entry. The link itself keeps its original timestamp.
- When the [Magni website](https://magni.fkn.app/) opens a channel, recording or clip, choose **Share 8 seconds** in the player to identify a song. Tally shares a single audio sample with Magni. Decline or stop sharing to discard the request without pausing playback. Private media links are excluded.
- Use **Identify music** in player controls to recognize a song through [Magni](https://magni.fkn.app/) (`https:magni.fkn.app`, protocol `magni@1`). **All services** is selected by default. **Listen** takes one 8-second sample. Shazam receives a fingerprint, and Google and AudD receive an audio clip. Select Shazam alone for fingerprint-only matching. Matches show album covers when available, or a thumbnail from another matching service.
- **Auto-identify songs** starts on public videos when Magni is already installed for Tally. Turn it off in **Identify music**. Tally syncs your service or an explicit off choice with your FKN settings. Restoring a choice requires Magni on that device. Manually enabling it installs Magni for Tally without a second confirmation. FKN may show a brief installation notice. Tally checks the audible player locally and shows matches in the control bar. Only likely music triggers a search, at most once every 90 seconds. Two different windows help confirm a song change. Quiet music under speech or songs with similar instrumentation can be missed. A clip may contain speech. Pause, mute or hide the tab to suspend listening. Changing videos discards the current sample. The microphone is never used.
- Paste a Twitch recording link or open `https://tally.fkn.app/videos/123?t=2m` with the recording ID and optional timestamp. Playback starts automatically when available. If a recording requires account access, connect Twitch and allow the playback check. Public clips play from the highest supported MP4 rendition. The header also accepts standalone HTTPS links ending in `.m3u8` or `.mp4`. Media addresses stay out of routes, history and room messages.
- Tally requests progressive MP4 in 512 KiB ranges and loads the demuxer only for a longer file. A non-range response is limited to 16 MiB. The streaming paths need MediaSource and a browser-supported codec.
- Click the video or press **K** or **Space** to toggle playback. On touch screens, the first tap reveals hidden controls. Double-click or press **F** for fullscreen. **M** toggles mute and the up and down arrows adjust volume. Your chosen volume and mute carry over to the next channel in this tab. A browser’s autoplay mute applies to one video.
- In fullscreen, use **Show fullscreen chat** beside the exit button to read live or replay chat. The same room, draft and tools move beside the picture or below it on a portrait phone. Tally remembers this choice separately from the regular sidebar.
- For recordings with published chapters, choose **Chapters** next to the playback time. Up and Down move between chapters. Enter jumps to a chapter and keeps a paused video paused. The timeline shows chapter divisions, and hovering shows the chapter name. Round markers indicate your saved moments.
- **T** or **Alt + T** opens theater. Chat can stay beside the video. Use **Channel details** to reveal the creator controls. **Esc** exits.
- **I** switches between the channel and its mini player. Browsing keeps a playing public stream in a floating player on desktop or a strip above the phone navigation. Click the title or expand button to return, or choose **Watch** on a phone. **Esc** closes the mini player. Turn off **Keep playing in Browse** to stop automatic handoff. **Settings** > **Playback** can also make the Tally logo close a floating player.
- Drag the picture, title or grip to move the mini player. Drag an edge or corner to resize. For keyboard control, focus the grip or top-left corner and use the arrow keys. Hold **Shift** for larger steps. Double-click the grip or an edge, or press **Home** or **0** on a handle, to reset the position or size. Tally remembers the desktop layout without saving what you watched.
- Returning to the same live channel from the mini player restores ordinary unsent chat text. The draft stays in memory for that player and account only. Replies and messages being sent do not carry over.
- Scroll over the speaker or volume slider to adjust volume. The player and mini player briefly show the percentage, including 0% when muted. In **Player settings**, choose whether a click toggles playback and whether each new selection starts in theater mode. Keyboard controls and automatic playback work independently. Quality, audio tracks and captions appear when available. Recordings and clips support 0.5× to 2× playback. Theater and picture-in-picture controls depend on the viewport and browser.
- Under **Player settings** > **Advanced**, **Low Latency** keeps a live broadcast closer to the current moment. Turning it off allows extra buffering. Neither choice moves a paused or rewound viewer. **Mini Player** controls the same setting as **Keep playing in Browse**. **Video Stats** shows resolution, frames, dropped frames and buffer size, plus live latency, bitrate, throughput and codecs when available.
- **Player settings** > **Advanced** > **Live during breaks** is on by default. When Twitch supplies a [simultaneous picture](https://help.twitch.tv/s/article/picture-by-picture-ads?language=en_US) for the same channel, Tally can show it at up to 360p with the live audio. The original picture stays above chat or in an inset. Click the smaller picture to swap them. On supported browsers the floating picture-in-picture window follows the large picture, even in a background tab. Sound follows the larger picture and respects mute. If you switch tabs, Tally keeps playing live audio during the break. A muted tab without picture-in-picture releases the preview until you return or unmute. Turning the setting off immediately restores the original player and stops preview requests in this tab.
- With **Over-screen messages** enabled, **Picture in picture** carries the video and chat overlay together on desktop browsers that support Document Picture-in-Picture. The chat editor and your draft stay on the page. Choose **Return video to tab** or close the window to bring the same player back. Embedded apps and other browsers keep their usual video-only PiP where available.
- In **Player settings**, turn on **Ambient mode** and choose the area, color and spread. **Full page** carries the picture’s colors through the header, sidebar, chat and channel details. The [shared renderer](https://github.com/banou26/media-player#ambient-lighting-for-other-players) samples the video once for the glow and any letterbox bars. Ambient mode starts off and respects reduced motion. Fullscreen, picture-in-picture and the mini player suspend the effect.

### Authorized media delivery

Tally starts with the public playback decision for the selected channel, recording or clip. An explicit grant allows the player to request HLS or MP4 and lasts only in memory. A simultaneous picture requires its own grant for the same channel during a marked break. Pausing, hiding the page without picture-in-picture, switching to the mini player or leaving the stream releases that picture.

When Twitch refuses the public recording or its master playlist, Tally can check the same recording in the connected account’s non-playing directory. Only approved rendition lines or a refusal category return to the player. Logging out releases the recording and its buffer. If Twitch declines the account check, playback stays stopped. Tally identifies a subscription requirement only when the refused recording also has matching channel subscription limits. Choose **Retry** if your access changes. Downloads still require a public source.

Tally checks subscription benefits while the sidebar loads. When Twitch confirms a subscription, Tally asks FKN for permission to run a [playback check](src/player/subscriber.ts) in the signed-in Twitch directory. The [directory](src/account-requests.ts) verifies the account, channel and subscription, then requests the master playlist. Only approved rendition lines leave the directory. Tally keeps matching qualities on that feed through background playback, browsing and the mini player.

Ordinary live video starts immediately. When Twitch marks a break, Tally waits up to 4.5 seconds to find out whether the viewer is subscribed. Once confirmed, the player waits for Twitch’s signed-in playback decision before buffering the break. Temporary network errors retry the same subscriber playlist. A late confirmation can replace a buffered public break with the subscriber stream. The two feeds can use the same segment numbers for different video, so Tally starts a fresh buffer in the same player. A pause or rewind keeps its place. Tally retries an interrupted lookup once. Declining permission or an unavailable subscriber feed leaves public playback available. Twitch decides which breaks apply. Changing channels or signing out releases the subscriber feed.

The playback operation and live playlists use the current second in their request headers so a cached playlist cannot freeze the live window. Segment and byte-range requests stay unchanged. On pages without a playback operation, Tally also understands media links in HTTP or HTML alternates, video elements, social metadata and structured video data.

### How live breaks work

[Tally](src/player/player.tsx) attaches one primary video to the [shared player](https://github.com/banou26/media-player) for playback, seeking, speed and fullscreen. [startHls](src/player/hls.ts) uses hls.js and the [FKN loader](src/player/loader.ts) for manifests, playlists, fragments and byte ranges. The loader preserves the effective URL after redirects. The primary decoder keeps its buffer, quality choice and live clock during a break.

- [Break detection](src/player/breaks.ts) compares each fragment’s broadcast time with a finite Twitch date range. A future or expired marker, a discontinuity or a blank title alone does not start a preview. During a break, Tally keeps the selected picture and sound through short runs of live labels if the playlist shows another commercial within five seconds. It remembers the confirmed break times across missing markers and checks that both videos remain aligned even if the live target moves.
- Two distinct consecutive live fragments clear of another imminent commercial confirm the return. A brief refill preserves the first moving fragment. A playhead just past the final dated fragment can wait for a playlist update, but cannot confirm a return on its own. If the playlist stops inside the marked break before it covers the next five seconds, Tally checks one more advancing playlist within the same deadline. If the status stays unclear for four seconds, Tally restores the main picture once and waits for confirmed live playback before trying another preview. A deliberate rewind away from live releases the preview.
- [BreakPreview](src/player/break-preview.tsx) asks [the playback provider](src/player/twitch.ts) for one independent decision. When a marked break fragment is within 2.5 seconds, [the second decoder](src/player/picture-hls.ts) can prepare a muted, hidden preview. It checks the channel, compatible renditions and broadcast timestamps. It can try a second small rendition from the same master when the first also carries a break.
- Picture and sound switch only once the main video enters the break and the live preview is moving and aligned. If playback starts in a break, or Twitch announces it late, [audio controls](src/player/audio.ts) briefly quiet the break while waiting for the preview, for up to 1.5 seconds of playback. The original playlist keeps refreshing. If starting the audio device briefly holds the preview back, Tally can catch up at 1.05× within the verified live buffer. A second or growing delay still ends the preview. A confirmed return to live restores the primary picture and latest audio choices. If the preview is missing, refused, stale or interrupted, the original remains available. Visible captions or multiple audio tracks keep the original presentation.

**Video Stats** shows the current result, switch time, clock difference and any fallback reason. Those measurements stay in memory. The [two-clock check](tests/browser/continuity.spec.ts) uses [generated media](tests/fixtures/media/continuity/README.md) and a moving playlist. It reads the visible clocks and measures the two audio frequencies, including on return to the original stream. Run `npm run build` and `npm run test:browser -- tests/browser/continuity.spec.ts` with Playwright Chromium. A working audio device or a silent virtual sink is required for frequency checks.

### Custom media provider

For a deployment with authorized delivery, set `VITE_TALLY_MEDIA_ORIGIN` at build time to the provider’s HTTPS origin. It is a public value and must contain only the scheme and host. The following paths are Tally’s provider contract.

| Selection | Resource at the configured origin |
| --- | --- |
| Channel | `/live/<channel>.m3u8` |
| Broadcast | `/video/<id>.m3u8` |
| Clip | `/clip/<slug>.mp4` |

Serve all variants and segments from the same origin. The player also recognizes Twitch’s delivery hosts for Twitch media and [Mux manifest and chunk hosts](https://www.mux.com/docs/core/content-security-policy) for streams from `stream.mux.com`. Byte-range requests must receive a matching HTTP 206 response with Content-Range. Keep secrets out of build variables.

## Chat and sharing

Tally renders its own chat, including the composer and error states. It never loads Twitch’s chat page. With your permission, Tally uses Twitch’s non-playing account directory to check your channel and identity and apply signed-in actions. If a request fails, the feed stays open.

Switch between **Chat** or **Replay**, **Moments** and **Channel** without losing the draft. On rewind, **With video** holds messages beyond the picture’s broadcast time. **Live chat** restores the current conversation. Click an underlined live timestamp to jump to that message. Plain timestamps fall outside the available video or have no matching broadcast clock. When delayed, confirm before posting to the current room or keep the draft.

Use the message icon at the top of chat to show new messages on the picture. This starts off and works with the sidebar open or closed, including in fullscreen. Live chat follows the selected clock. Replay comments appear as playback reaches them. Pausing or seeking clears the overlay. Removed messages and hidden spoiler text stay off the picture.

Open **Player settings** > **Over-screen messages** or **Chat settings** > **Customize over-screen messages**. Set filters, spacing, font, size, opacity, animations, display time, position and subtitle clearance. **Maximum message area** limits messages to 10% through 100% of the picture height, starting at the top or bottom. **Hide bot messages** keeps bots off the picture without filtering the room. Leave that off to hide just bot command replies. **Transparent background** removes the box behind each message while keeping text and emotes at the selected opacity. **Show identity badges** uses each message’s chat badges, including channel artwork. You can hide usernames separately. **Preview messages** uses fictional examples and leaves the live switch alone. **Reset to defaults** resets just these choices.

Open **More chat tools** for **Pause chat**, search or **While you were away**. Catch-up offers the paused position, live video and recent reactions. Missed messages and marker names stay hidden until you reveal them. The quick emote drawer sits above your draft. **All emotes** opens the full picker.

Settings, viewer cards, moderation, emotes and commands open inside chat. **Escape** closes the current panel. On short phones, channel details follow chat so the composer stays in reach.

Drag the edge between chat and the picture to resize the column. Focus that edge and press **Left** or **Right** for 10 px steps, or hold **Shift** for 40 px. **Home** and **End** choose the smallest and largest sizes. Double-click the edge or press **Enter** to reset. **Escape** cancels a drag. Tally remembers the width on this device and fits it to smaller windows. Stacked chat uses the full width.

To watch only the conversation, use **Chat settings** > **Popout chat** or open [a Tally chat window](https://tally.fkn.app/#/chat/twitchdev). Paste a Twitch popout or embed chat link into the top search box to open that room in Tally. The original video and draft stay in place. The new window has its own draft.

- Open **Activity feed** above chat to see recent subscriptions, gifts, raids, Cheers, announcements and moderation actions. The feed holds the last 50 events in this room.
- A **New messages** line separates incoming chat while you scroll back, pause or switch tabs. It stays for 30 seconds after you return. Click a message to leave a separate read mark. Open a reply to read its thread below the room, even when the original message has left the chat window. **Search thread** filters just that discussion. The room keeps its messages, search and draft. Press **Escape** to close the thread search, then again to close the thread.
- Turn on **Group consecutive messages** in Chat settings to put neighboring messages from one author under a single heading in live chat and replays. Each line keeps its time and actions. Replies, cheers, notices, read markers and pauses longer than two minutes separate groups.
- Search by text or `from:login`. When signed in, choose **Mentions and replies** in search or type `/mentions`. Combine terms to narrow the results. For example, `/search to:me from:river` finds mentions and replies to you from river. Searches run locally on the messages still in chat.
- Click a name for message history, **Track** to highlight that chatter in this tab, or **Filter chat** to isolate their messages. Tracked names clear on reload. Double bars such as `||the ending||` hide spoilers until you reveal them.
- **Chat settings** includes font size, pausing on hover, badge and emote display, role styling, message grouping and filters for bots, commands and actions. Scroll back or enable **Pause scrolling on hover** to hold your place as new messages arrive. **Hide messages from other channels** also applies to earlier messages, pins and the activity feed in shared chat.
- Public chat uses the browser’s WebSocket. **Retry chat** reconnects without reloading the video. Chat can switch sides, reverse order, alternate row colors, show timestamps, highlight first messages, pin highlights, filter words and optionally retain removed text. Chat is limited to 300 rows. Hover over the chat mode above the input for a short summary. Click or tap it for all restrictions, including the minimum follow time. The message you’re replying to appears above it.
- Signed-in chat loads up to 25 earlier messages when Twitch supplies them. Message IDs keep overlapping history and live chat in sync. Guests can enable **Load earlier guest messages** in **Chat settings**. This sends the channel name to [Recent Messages](https://recent-messages.robotty.de/) without cookies to request up to 50 messages. The setting starts off. Live chat continues if history is unavailable.
- Click a name or enter `/user name` to see a recent chatter’s badges, mention them, visit their channel or **Mute here**. **Chat identity** offers your current name colors, badges and eligible subscriber flair.
- **Recent chatters** groups the authors of visible messages by role in live chat and replays. **People in chat** requests the channel list from Twitch when available. Collapse any group or search across them, including by `@login`. A bot that moderates the channel appears in both groups. **Moderators** (`/mods`) and **VIPs** (`/vips`) show just that group. When Twitch does not provide the list, Tally labels the results as recent and uses badges from visible messages in this room.
- Tally’s emote picker loads BetterTTV, 7TV and FrankerFaceZ independently and includes Twitch emotes seen in visible chat. When signed in, the picker loads your available Twitch emotes and refreshes after a confirmed emote unlock. Tab and Shift+Tab move through available matches, with emotes before names. Type `@` to complete a login or display name, or `:` for emotes. Escape restores the original text.
- Press **Chat** or Enter to send once. New room rules and moderator warnings need a separate acknowledgement. A rejection or uncertain reply leaves the draft in place. Use Up and Down to recall recent sends.
- Type `/` for available commands or `/help` for a list. Tap a suggestion or use the arrow keys and Enter to fill in the draft. Tab completes a prefix. Escape dismisses suggestions or undoes a completion. Only `/me` sends a public chat action. Unknown commands stay in the input.
- Hover over a message or tap its menu to reply, copy, or delete a message you own. From the keyboard, focus the message list and press Enter, move between actions with the arrow keys, and press Escape to return. A reply links to the message you chose. It never includes hidden spoiler text or sends automatically when a parent disappears.
- Find live polls and predictions above chat with the question and time left to participate. Open a question to see results, sign in, cast a free vote or choose a side and the number of points to predict. Locked predictions show results only. Open your Channel Points balance to claim a bonus or review rewards. When cheering is available, choose the Bits balance and review the amount before confirming.
- While watching a live channel, **Chat settings** > **Auto-claim free bonuses across channels** can collect Twitch’s free Channel Points bonuses. It starts on. Tally checks every 30 seconds while the tab is visible and the stream is playing. Turn it off once to stop checks across channels. Only the preference syncs. Anonymous chat suspends checks. An unconfirmed claim or permission refusal stops automatic claims for this Twitch session until you re-enable them. Redeeming rewards, spending points or Bits and sending messages always require separate actions.
- In a room you moderate, the shield toggles **Mod View**. It opens the activity feed alongside room controls and adds **Moderate** to eligible messages. Choose **Start in Mod View where I moderate** in **Chat settings** to use this layout automatically. The shield switches back for this room without changing your saved preference.
- Moderators can select **Moderation** in settings or **Moderate** on a chatter’s message. Commands such as `/timeout name 2m reason`, `/warn name reason`, `/announce message` and `/slow 15` fill the same editable form. Review the details and confirm the change separately. Returning to the draft closes the review. Tally checks the moderator role again before applying the change. Twitch decides which actions are available.
- To recommend another channel, use `/shoutout name` and check both channel names before confirming. For announcements, choose the default color, blue, green, orange or purple. A command such as `/announceblue Welcome back` fills in the color and message. You can edit both before reviewing.
- **Share** copies the public Tally link. If clipboard access is unavailable you can select the link yourself.
- Watch Together shares the leader’s public selection. The leader can pass control to another member, and the owner can take it back. Each viewer resolves their own media. Recordings and clips follow the leader’s position, pause state and speed. Live streams synchronize only where both playlists carry matching broadcast timestamps. Manually entered media stays independent.
- **Party chat** sends messages to Watch Together participants only. Choose **Show party messages over video** to see new messages on the picture. The party uses names and pictures shared through Social, with generated names when a profile is unavailable. Up to 200 messages stay in memory until you leave.
- Choose **Watch together** > **Show this on Social** to share just the current selection. A broadcast icon in the player opens the sharing controls. Sharing stops when you leave that selection, finish watching, pause a recording for two minutes or withdraw permission.
- **Start Watch Together when sharing on Discord** is off by default. Turn it on in **Settings** > **Playback** or **Watch together** to share a join link. Anyone with the link can join. Stopping sharing ends a room started this way. A party you started manually stays open. Only its host can share its invite on Discord.

## Verify

The local gate runs type checking, lint, unit tests, both production builds, package inspection and headless muted Chromium. It uses real video decoding with generated media and simulated account pages. It requires Playwright Chromium.

```sh
npx playwright install chromium
npm run gate
```

For optional checks with another installed browser, use `npm run test:browser -- --browser=webkit` or `npm run test:browser -- --browser=firefox`. The media fixtures use H.264 and AAC.

Use `tests/live/playback.mjs` after a build to check the local site, an existing deployment with `--site`, or the local package in the real FKN shell with `--fkn`. The last check serves `dist/` from a browser-only test origin and allows the declared sites in a fresh profile. It does not publish or install a package. To test an unpacked FKN extension, set `TALLY_TEST_EXTENSION` and optionally set `CHROMIUM_BIN` to a full Chromium build.

```sh
node tests/live/playback.mjs --local click/turtlesandchill
node tests/live/playback.mjs --site cards
node tests/live/playback.mjs --site phone/turtlesandchill
node tests/live/playback.mjs --site live/turtlesandchill
# Choose a channel currently streaming together with another live channel in Shared Chat.
node tests/live/playback.mjs --site together/canniny
node tests/live/playback.mjs --local room/fps_shaka
node tests/live/playback.mjs --site history/turtlesandchill
node tests/live/playback.mjs --local picture/bobross
node tests/live/playback.mjs --local ambient/turtlesandchill
node tests/live/playback.mjs --local video/335921245 clip/IncredulousAbstemiousFennelImGlitch
node tests/live/playback.mjs --local party/335921245
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --fkn sign-in
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --local following
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --local recheck
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --local second-tab
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --local stories
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --local creator-clips
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --local actions
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --local chat
TALLY_TEST_MEDIA=https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8 node tests/live/playback.mjs --local direct
```

Choose a currently live channel. The `click` check opens the sidebar link and verifies that video frames and the live window continue advancing without further interaction. The `live` check opens a channel directly and tests rewind when there is enough history. For `room`, choose a channel with active chat. The check reads messages, completes `/mods` as a guest and opens the rules while a local draft and playback stay in place. Twitch checks never accept a supplied media URL. The last command plays a separate [public HLS example](https://github.com/video-dev/hls.js/#getting-started) from the header. Sign-in checks stop at Twitch’s form and need the extension. Without it, `tests/live/cloud-login.mjs` checks the form through FKN’s cloud. They leave account details and real chat untouched.

The `phone` check taps Search with the real FKN bar present, opens a live channel, reveals the player controls, toggles chat and returns from Browse. It checks that the same video stays connected and playing on a 390-pixel-wide touch screen. Set `CHROMIUM_BIN` to choose an installed Chromium executable with or without the extension. For this check inside the FKN shell, Chrome 159 delivered taps correctly on macOS. Playwright’s Chromium 149 headless shell sometimes placed the mouse event following a tap 48 pixels above it.

The `following`, `recheck`, `second-tab`, `stories`, `actions`, `creator-clips` and `chat` checks run only with a local build and an unpacked extension in a temporary profile. They use fictional pages to check manual and automatic sign-in completion, the five Following views, the Stories viewer, the notification picker, cancellation, following, unfollowing, a chat identity change and two simulated chat submissions. The chat check also verifies that no Twitch chat page opened. The `second-tab` check finishes sign-in on a separate page and verifies that Tally leaves it open. The `creator-clips` check verifies a single browser download of a local test file after choosing a format.

The optional `picture` check waits up to 90 seconds for a real simultaneous broadcast. It checks that the native picture-in-picture window shows the live preview and returns to the original video, verifies both videos advance, checks live audio with a local level meter and requires the same main player to return with the newly selected volume. No audio recording is saved. It times out if the channel offers no preview during the observation.

The `ambient` check starts an actual broadcast and verifies that both the player glow and the full-page background receive color. It turns the effect off and checks that the original video continues. Both builds check for the shared playback store and a single `@banou/media-player/ambient` renderer. [Vite](vite.config.ts) resolves the library’s `Player` and `usePlayer` exports to the store module shipped in its npm package. This keeps the file decoders, default skin and a second UI runtime out of Tally.

The longer `history` check uses a low rendition when available. It waits for retained video, rewinds 40 seconds, checks that newer video continues to arrive while behind and returns live. Choose an uninterrupted broadcast with enough available history.

The `party` check uses a public recording longer than 20 seconds and two separate guest browsers without the extension. It creates a temporary FKN room, verifies a synchronized pause, handoff, seek, reclaim and resume, then leaves. The invite stays in memory.

## Distribution

`build/` is the static site. Its `/.well-known/fkn.json` declares embedding policy. `dist/` contains the FKN package. The repository root stays private to npm. The distributed manifest declares the registered app ID and the `fkn-type:app` discovery keyword. FKN supplies the HTML document, so the package entry adds the app root and stylesheet before starting.

After **Verify Tally** passes on `main`, [Publish](.github/workflows/publish-lib.yml) signs new versions with the registered FKN key. npm trusts the GitHub Actions workflow `banou26/tally` / `publish-lib.yml` through OIDC. The workflow checks the published files against the FKN signature. Local builds are unsigned until the signing step.

The package build checks file digests, content types, network and embedding rules, the icon and store images with `@fkn/package-manifest`. The browser tests check the dimensions and compare the packaged icon, cover and banner with the header logo. The catalog images ship only in the package.

To refresh the artwork, install Playwright Chromium and FFmpeg with libx264, then run `npm run build` followed by `npm run store-art`. The script exports the header logo from [src/ui.tsx](src/ui.tsx) to `src/favicon.svg` and uses it in the cover, banner and sample channel avatars. It captures desktop with full-page lighting, theater and phone layouts using local HLS, a fictional desktop account and simulated chat. Review `src/favicon.svg` and the five WebPs in `store/`, then run `npm run gate` to rebuild and check the site and package.

To check an archive, run `npm pack ./dist`, install the resulting tarball in an empty temporary directory with `npm install --offline --ignore-scripts`, and set `TALLY_TEST_PACKAGE` to that installation's `node_modules/@banou/tally` directory when running the `--fkn` check. This serves only the local files for a test session in fkn.app. It does not sign or publish anything.

### Cloud sign-in checks

Run `node tests/live/cloud-login.mjs chromium --desktop-bridge` to exercise the real SDK with Desktop's signed-out frame capability.

The browser tests use fictional accounts. The live check needs a memory-capped runner and a fresh headless browser without the extension. After `npm run build`, run `node tests/live/cloud-login.mjs firefox`. The check opens the Twitch form without entering credentials, observes it for 26 seconds and closes it. It ends early at 24 frames, since a page that keeps creating nested frames would exhaust the browser.

`node tests/live/cloud-clear.mjs firefox` checks the other half, Log Out: it attaches FKN’s jar for Twitch without loading Twitch and asks FKN to remove Twitch’s cookies. A fresh browser holds none, so the check proves that the deployed platform accepts the call and releases its frames.
