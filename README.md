# Tally

[Watch on Tally](https://tally.fkn.app) or run the Twitch viewer locally. The web app and the FKN package share one codebase.

## Run locally

Use Node 24 with npm. Run `npm ci`, then `npm run dev`. Open http://localhost:4567 and enter a channel name or paste a Twitch link. Videos keep their timestamp. Browser history tracks selections.

Featured channels, playback and guest chat work without an account or extension. Tally requires no Twitch developer registration.

## Connect Twitch

Choose **Sign in** or **Sign in to chat**. If needed, FKN offers its browser extension. Tally uses [`attachFrame`](https://docs.fkn.dev/guides/frames/) with `cookies: 'native'` to check for an existing Twitch session. When Twitch asks you to log in, complete that step inside its page.

Twitch makes account requests in the attached pages. Tally never reads or stores your password, browser cookies or Twitch tokens. The directory asks for permission to read the channel and video cards shown by Twitch. Declining leaves the player and chat available.

The tab remembers a single reconnect flag and checks Twitch again on reload. **Disconnect** clears that flag and the lists in Tally. To sign out of Twitch itself, use Twitch.

## What works

- Live, VOD and clip playback using Twitch's own frames. Under 400 pixels wide, use the Twitch watch link. Inside a restricted frame you can copy the link.
- On a playing live stream, use **10s** to rewind within the video already buffered in your browser. Repeat to go further back while earlier video remains. **Go live** jumps near the newest buffered segment. This needs the FKN extension and works without signing in.
- Read public chat in Tally. Switch sides, reverse the feed, color alternate rows, filter words, highlight first messages, pin highlights, enable optional sounds and choose whether to retain locally removed text. Chat keeps at most 300 rows.
- After connecting, switch to **Twitch chat** to write and send. To use Tally’s emote picker, draft a message, select **Copy and open Twitch chat**, then paste and send in Twitch.
- Native Twitch emotes and a searchable picker for BetterTTV, 7TV and FrankerFaceZ. Tab completes emotes before names.
- Browse live channels, search, view followed channels, and open broadcasts and clips after sign-in. Select **Watch with live chat** to play a recording alongside current chat. Jump near its end when Twitch lists the duration. **Return to live** restores the channel.
- **Clip options** opens Twitch’s own page with the actions available to your account.
- Watch together uses FKN rooms to follow the leader's selection. Share a selected public link on Social only when you choose to. Invites, chat and viewing history are never saved by Tally.

Twitch controls ad-free eligibility, subscriber access and playback inside the embed. Tally does not provide general video downloads, a continuous recording of live streams, synchronized pause and seek, or account automation.

## Verify

The local gate runs type checking, lint, unit tests, both production builds, package inspection and headless muted Chromium. The browser suite reads the built files and intercepts upstream responses. It requires the Playwright Chromium binary.

```sh
npx playwright install chromium
npm run gate
```

For a separate live playback check, build the site and supply available public targets. The check starts a fresh muted Chromium profile and measures video time and decoded frames. It never sends a chat message.

```sh
npm run build
node tests/live/playback.mjs clip/IncredulousAbstemiousFennelImGlitch
```

Use `--site` before the targets to check the hosted site. To test FKN before a release, run `npm run build:npm` and pass `--fkn`. That check opens the real FKN shell in an empty browser profile, serves `dist/` inside that browser as `tally.test`, and allows the declared Twitch and emote connections for that test. It does not publish or install a package.

Use `sign-in` as the target to test dismissing FKN setup. For a check with an unpacked FKN extension, set `TALLY_TEST_EXTENSION` to its build directory. This uses full Chromium in a temporary profile. Set `CHROMIUM_BIN` to select a local full Chromium build. With the extension, `sign-in` stops at Twitch’s login form and a live channel target tests rewind and return against decoded video. Automated account checks use simulated Twitch pages and never enter credentials or send messages.

```sh
node tests/live/playback.mjs --local sign-in
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --fkn sign-in
TALLY_TEST_EXTENSION=/path/to/extension/build node tests/live/playback.mjs --site live/turtlesandchill
```

## Distribution

`build/` is the static site. Its `/.well-known/fkn.json` declares embedding policy. `dist/` is a private, unsigned package assembled from the same sources. FKN supplies its own HTML document, so the package entry adds the app root and styles first. The generated package manifest and Privacy view use the same network inventory. FKN release signing generates the root `fkn.json` only after a package identity and signing keys are registered. CI only verifies builds. There is no publishing workflow.
