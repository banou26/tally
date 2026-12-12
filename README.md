# Tally

[Tally](https://tally.fkn.app) is a Twitch client for the browser and FKN. It uses a native video element with its own controls.

**Click a live channel, recording or clip to start watching.** Tally loads public Twitch video through FKN and plays it in the page. If the browser blocks autoplay with sound, Tally starts muted. Use the speaker button to unmute.

## Run locally

Use Node 24 with npm. Run `npm ci`, then `npm run dev`. Open http://localhost:4567 and click a live channel or enter its name or Twitch link. No developer account or media origin is required for public live playback.

## Connect Twitch

Choose **Sign in** or **Sign in to chat**. FKN offers its extension when needed. Tally uses [`attachFrame`](https://docs.fkn.dev/guides/frames/) with `cookies: 'native'` to check for an existing Twitch session and open Twitch login only for a guest.

Twitch handles account requests inside its own pages. Tally never reads or stores your password, browser cookies or account tokens. The directory asks permission to read visible channel and video cards. The tab remembers a reconnect flag and checks Twitch again on reload. A reload waits briefly for the extension without opening setup. **Disconnect** clears that flag and Tally’s lists. To sign out of Twitch itself, use Twitch.

## Playback

- Opening a channel from Browse, Following, search, the sidebar or a direct channel link starts playback. Selecting the same channel while watching a recording with live chat returns to live and keeps chat connected.
- Tally retries a temporary lookup failure once. If a live playlist stops advancing and playback runs out of video, Tally refreshes the stream once. An unchanged stream, offline channel or access refusal keeps chat open and offers **Retry**.
- Tally uses [FKN fetch](https://docs.fkn.dev/guides/fetch/) for watch metadata, posters, playlists, segments and MP4 ranges. FKN uses the browser extension when available and otherwise its cloud transport. Media requests omit account credentials. The browser video element receives only a local object URL.
- The HLS engine and its worker load on demand. Live controls cover the continuous playlist and can reach up to a minute back using video still buffered and seekable in the browser. Rewind moves back up to ten seconds per click. **Go live** catches up and resumes. Pause stops new segment reads once the frame is available. Live playlists keep updating. If a long pause leaves a gap, **Play** resumes at the earliest available segment.
- Drag the progress bar to preview a time, then release to seek once or press **Escape** to cancel. The arrow keys seek immediately. Opening another timestamp in the same recording, including with Back and Forward, reuses the active player.
- Public recordings use HLS and support Twitch timestamp links. Public clips play from the highest available supported MP4 rendition. On a playback refusal, use **Retry** or **Open on Twitch**. The header also accepts standalone HTTPS links ending in `.m3u8` or `.mp4`. Media addresses stay out of routes, history and room messages.
- Tally requests progressive MP4 in 512 KiB ranges and loads the demuxer only for a longer file. A non-range response is limited to 16 MiB. The streaming paths need MediaSource and a browser-supported codec.
- Click the video or press **K** or **Space** to toggle playback. With the player focused, **M** toggles mute, **F** toggles fullscreen and the up and down arrows adjust volume. Your chosen volume and mute carry over to the next channel in this tab. A browser’s autoplay mute applies to one video.
- In **Player settings**, choose whether a click toggles playback, scrolling changes volume and each new selection starts in theater mode. Keyboard controls and automatic playback work independently. Quality, audio tracks and captions appear when available. Recordings and clips support 0.5× to 2× playback. Theater and picture-in-picture controls depend on the viewport and browser.

### Authorized media delivery

Tally reads the public web playback configuration from the selected Twitch page as data. It runs no Twitch scripts or embedded player. The player requests guest playback for that selection only. An explicit grant allows the player to request HLS or MP4 and lasts only in memory. A refusal stops playback. This depends on Twitch’s current web page format and covers public content only.

The playback operation and live playlists use the current second in their request headers so a cached playlist cannot freeze the live window. Segment and byte-range requests stay unchanged. On pages without a playback operation, Tally also understands media links in HTTP or HTML alternates, video elements, social metadata and structured video data.

For a deployment with authorized delivery, set `VITE_TALLY_MEDIA_ORIGIN` at build time to the provider’s HTTPS origin. It is a public value and must contain only the scheme and host. The following paths are Tally’s provider contract.

| Selection | Resource at the configured origin |
| --- | --- |
| Channel | `/live/<channel>.m3u8` |
| Broadcast | `/video/<id>.m3u8` |
| Clip | `/clip/<slug>.mp4` |

Serve all variants and segments from the same origin. The player also recognizes Twitch’s delivery hosts for Twitch media and [Mux manifest and chunk hosts](https://www.mux.com/docs/core/content-security-policy) for streams from `stream.mux.com`. Byte-range requests must receive a matching HTTP 206 response with Content-Range. Keep secrets out of build variables.

## Browsing, chat and sharing

- Browse live and followed channels, search, and open broadcasts and clips after connecting Twitch. **Watch with live chat** keeps the selected channel’s chat beside a recording.
- Public chat uses the browser’s WebSocket. **Retry chat** reconnects without reloading the video. Chat can switch sides, reverse order, alternate row colors, highlight first messages, pin highlights, filter words, and optionally retain removed text. Chat is limited to 300 rows.
- Tally’s emote picker loads BetterTTV, 7TV and FrankerFaceZ independently and includes Twitch emotes seen in visible chat. Tab and Shift+Tab move through available matches, with emotes before names. Type `@` to complete names only or `:` for emotes. Escape restores the original text.
- Switch to **Twitch chat** to write and send. To bring a Tally draft into Twitch, choose **Copy and open Twitch chat**, paste it and send there. If the browser declines clipboard access, copy the selected text yourself and choose **Open Twitch chat**. Your draft stays in the Tally tab for the current channel.
- Watch Together shares the leader’s public selection. The leader can pass control to another member, and the owner can take it back. Each viewer resolves their own media. Recordings and clips follow the leader’s position, pause state and speed. Live streams synchronize only where both playlists carry matching broadcast timestamps. Manually entered media stays independent.
- Social sharing is opt-in for the selected Twitch link and ends on navigation, playback ending or permission withdrawal. Tally does not provide general downloads or change Twitch access rules.

## Verify

The local gate runs type checking, lint, unit tests, both production builds, package inspection and headless muted Chromium. It uses real video decoding with generated media and simulated account pages. It requires Playwright Chromium.

```sh
npx playwright install chromium
npm run gate
```

For optional checks with another installed browser, use `npm run test:browser -- --browser=webkit` or `npm run test:browser -- --browser=firefox`. The media fixtures use H.264 and AAC.

Use `tests/live/playback.mjs` after a build to check the local site, an existing deployment with `--site`, or the private package in the real FKN shell with `--fkn`. The last check serves `dist/` from a browser-only test origin and allows the declared sites in a fresh profile. It does not publish or install a package. To test an unpacked FKN extension, set `TALLY_TEST_EXTENSION` and optionally set `CHROMIUM_BIN` to a full Chromium build.

```sh
node tests/live/playback.mjs --local click/turtlesandchill
node tests/live/playback.mjs --site live/turtlesandchill
node tests/live/playback.mjs --site history/turtlesandchill
node tests/live/playback.mjs --local video/335921245 clip/IncredulousAbstemiousFennelImGlitch
node tests/live/playback.mjs --local party/335921245
node tests/live/playback.mjs --local sign-in
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --fkn sign-in
TALLY_TEST_MEDIA=https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8 node tests/live/playback.mjs --local direct
```

Choose a currently live channel. The `click` check opens the sidebar link and verifies that video frames and the live window continue advancing without further interaction. The `live` check opens a channel directly and tests rewind when there is enough history. Twitch checks never accept a supplied media URL. The last command plays a separate [public HLS example](https://github.com/video-dev/hls.js/#getting-started) from the header. Sign-in checks stop at Twitch’s form or dismiss extension setup. No credentials or chat messages are entered.

The longer `history` check uses a low rendition when available. It waits for retained video, rewinds 40 seconds, checks that newer video continues to arrive while behind and returns live. Choose an uninterrupted broadcast with enough available history.

The `party` check uses a public recording longer than 20 seconds and two separate guest browsers without the extension. It creates a temporary FKN room, verifies a synchronized pause, handoff, seek, reclaim and resume, then leaves. The invite stays in memory.

## Distribution

`build/` is the static site. Its `/.well-known/fkn.json` declares embedding policy. `dist/` is a private, unsigned package from the same code. FKN supplies its own HTML document, so the package entry adds the app root and stylesheet before starting. The root package manifest for signing requires a registered identity and keys. CI verifies builds only.

The package build checks its file digests, content types, network and embedding rules, icon and store images with `@fkn/package-manifest`. The browser gate decodes the packaged artwork and checks its dimensions. The site does not ship the catalog images. To refresh them, run `npm run build` and `npm run store-art` with Playwright Chromium and FFmpeg with libx264 installed. This captures the built app at desktop and phone sizes using local HLS and fictional chat. Review the four WebPs in `store/` before committing them.

To check an archive, run `npm pack ./dist`, install the resulting tarball in an empty temporary directory with `npm install --offline --ignore-scripts`, and set `TALLY_TEST_PACKAGE` to that installation's `node_modules/@banou/tally` directory when running the `--fkn` check. This serves only the local files for a test session in fkn.app. It does not sign or publish anything.
