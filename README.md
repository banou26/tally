# Tally

[Watch on Tally](https://tally.fkn.app) or run the Twitch viewer locally. The web app and the FKN package share one codebase.

## Run locally

Use Node 24 with npm. Run `npm ci`, then `npm run dev`. Open http://localhost:4567 and enter a channel name or paste a Twitch link. Videos keep their timestamp. Browser history tracks selections.

Featured channels, playback and guest chat need no app registration. For the live directory, followed channels and authenticated chat, provide the **public client ID** of a Twitch public client in Sign in or set `VITE_TWITCH_CLIENT_ID` in `.env.local`. Never put a client secret in a browser build. Twitch device approval and the resulting session stay in memory. Reloading signs Tally out locally. Sign out also requests token revocation.

## What works

- Live, VOD and clip playback using Twitch's own frames. Under 400 pixels wide, use the Twitch watch link. Inside a restricted frame you can copy the link.
- Guest and authenticated Twitch chat. Switch sides, reverse the feed, color alternate rows, filter words, highlight first messages, pin highlights, enable optional sounds and choose whether to retain locally removed text. Chat keeps at most 300 rows.
- Native Twitch emotes and a searchable picker for BetterTTV, 7TV and FrankerFaceZ. Tab completes emotes before names.
- Live directory, channel search, follows, broadcasts and clips after sign-in. If Twitch lists an archive for the current stream, rewind opens that recording and keeps chat live. Return to live restores the channel.
- Eligible broadcasters or editors can request clip permissions during sign-in. Download requires Twitch to supply a readable file.
- Watch together uses FKN rooms to follow the leader's selection. Share a selected public link on Social only when you choose to. Invites, chat and viewing history are never saved by Tally.

Twitch controls ad-free eligibility, subscriber access and playback inside the embed. The public API offers no general VOD download or raw live playlist. The frame exposes no playback clock to this client. Continuous DVR, synchronized pause and seek, wheel volume and account automation remain open.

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

## Distribution

`build/` is the static site. Its `/.well-known/fkn.json` declares embedding policy. `dist/` is a private, unsigned package assembled from the same sources. FKN supplies its own HTML document, so the package entry adds the app root and styles first. The generated package manifest and Privacy view use the same network inventory. FKN release signing generates the root `fkn.json` only after a package identity and signing keys are registered. CI only verifies builds. There is no publishing workflow.
