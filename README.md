# Tally

Tally is a Twitch client for the browser and FKN. This branch replaces Twitch’s embedded video player with a native video element and Tally’s own controls.

**Playback needs an authorized media source.** A Twitch watch link identifies a channel, broadcast, or clip. It does not guarantee a playlist or video file. The public Twitch pages tested for this build supplied previews only. When no playable source is available, Tally offers **Open on Twitch** and **Open video link**. There is no hidden player or embed fallback.

## Run locally

Use Node 24 with npm. Run `npm ci`, then `npm run dev`. Open http://localhost:4567 and enter a channel name or Twitch link. Tally keeps video timestamps and browser history for public watch links. Tally requires no Twitch developer registration.

## Connect Twitch

Choose **Sign in** or **Sign in to chat**. FKN offers its extension when needed. Tally uses [`attachFrame`](https://docs.fkn.dev/guides/frames/) with `cookies: 'native'` to check for an existing Twitch session and open Twitch login only for a guest.

Twitch handles account requests inside its own pages. Tally never reads or stores your password, browser cookies or Twitch tokens. The directory asks permission to read visible channel and video cards. The tab remembers a reconnect flag and checks Twitch again on reload. **Disconnect** clears that flag and Tally’s lists. To sign out of Twitch itself, use Twitch.

## Playback

- The player accepts direct HTTPS HLS playlists and MP4 files. Use **Open video link** on a watch page to provide media you have permission to play. A direct media address lives in memory for that selection and stays out of routes and room messages.
- Tally uses [FKN fetch](https://docs.fkn.dev/guides/fetch/) for watch metadata, posters, playlists, segments and MP4 ranges. FKN uses the browser extension when available and otherwise its cloud transport. Media requests omit account credentials. The browser video element receives only a local object URL.
- The HLS engine and its worker load on Play. Live controls follow the playlist window and its live sync point. Click the rewind icon for up to ten seconds back or **Go live** to catch up. For on-demand video, drag the progress bar or seek with the arrow keys.
- Tally requests progressive MP4 in 512 KiB ranges and loads the demuxer only for a longer file. A non-range response is limited to 16 MiB. The streaming paths need MediaSource and a browser-supported codec.
- Click the video or press **K** or **Space** to toggle playback. With the player focused, **M** toggles mute and **F** toggles fullscreen. Use the wheel over the video for volume. The quality menu appears for multiple renditions. Theater and picture-in-picture controls depend on the viewport and browser.

### Authorized media delivery

Without a configured media origin Tally checks the public watch page for a published media link. A player URL, an image and a watch page are never treated as video. Tally does not request third-party application credentials or relay Twitch login data to a media provider.

For a deployment with authorized delivery, set `VITE_TALLY_MEDIA_ORIGIN` at build time to the provider’s HTTPS origin. It is a public value and must contain only the scheme and host. The following paths are Tally’s provider contract.

| Selection | Resource at the configured origin |
| --- | --- |
| Channel | `/live/<channel>.m3u8` |
| Broadcast | `/video/<id>.m3u8` |
| Clip | `/clip/<slug>.mp4` |

Serve all variants and segments from the same origin. Byte-range requests must receive a matching HTTP 206 response with Content-Range. Keep secrets out of build variables. Tally has no default media provider and does not run one.

## Browsing, chat and sharing

- Browse live and followed channels, search, and open broadcasts and clips after connecting Twitch. **Watch with live chat** keeps the selected channel’s chat beside a recording.
- Public chat uses the browser’s WebSocket. Chat can switch sides, reverse order, alternate row colors, highlight first messages, pin highlights, filter words, and optionally retain removed text. Chat is limited to 300 rows.
- Tally’s emote picker supports BetterTTV, 7TV and FrankerFaceZ alongside native Twitch emotes. Tab completes emotes before names.
- Switch to **Twitch chat** to write and send. To bring a Tally draft into Twitch, choose **Copy and open Twitch chat**, paste it and send there.
- Watch Together shares the leader’s public selection. Each viewer resolves their own media. Social activity is opt-in. Tally does not synchronize playback clocks, provide general downloads or change Twitch access rules.

## Verify

The local gate runs type checking, lint, unit tests, both production builds, package inspection and headless muted Chromium. It uses real video decoding with generated media and simulated account pages. It requires Playwright Chromium.

```sh
npx playwright install chromium
npm run gate
```

Use `tests/live/playback.mjs` after a build to check the local site, an existing deployment with `--site`, or the private package in the real FKN shell with `--fkn`. The last check serves `dist/` from a browser-only test origin and allows the declared sites in a fresh profile. It does not publish or install a package. To test an unpacked FKN extension, set `TALLY_TEST_EXTENSION` and optionally set `CHROMIUM_BIN` to a full Chromium build.

```sh
node tests/live/playback.mjs --local sign-in
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --fkn sign-in
TALLY_TEST_MEDIA=https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8 node tests/live/playback.mjs --local video/123
```

The last command checks the [public HLS example](https://github.com/video-dev/hls.js/#getting-started) through the explicit media field. Omit `TALLY_TEST_MEDIA` to require automatic source resolution. A missing source fails that check. The sign-in check stops at Twitch’s form or dismisses extension setup. No credentials or chat messages are entered.

## Distribution

`build/` is the static site. Its `/.well-known/fkn.json` declares embedding policy. `dist/` is a private, unsigned package from the same code. FKN supplies its own HTML document, so the package entry adds the app root and stylesheet before starting. The root package manifest for signing requires a registered identity and keys. CI verifies builds only.
