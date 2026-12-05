# Traktina

Trakt for IINA. Website: [kuameh.github.io/traktina](https://kuameh.github.io/traktina/)

Traktina is an IINA plugin that scrobbles local movies and episodes to Trakt. It parses file names with `guessit-js`, matches them on Trakt, and keeps track of playback as you watch.

## Install

The best way to install it is from IINA itself.

- Open `Plugins` in IINA, choose `Install from GitHub`
- Paste `Kuameh/traktina`, and install it
- Restart IINA, and you should see the Trakt sidebar in the sidebar list. Click it, and follow the instructions to authenticate with Trakt.
- Keyboard shortcut for trakt sidebar: `⌘+T`
  That is also the best way to get future updates.

If you prefer, you can also download the `.iinaplgz` package from GitHub Releases and install that manually.

## Features

- Trakt device auth
- Movie and episode parsing with `guessit-js`
- Automatic Trakt matching
- `start`, `pause`, and `stop` scrobbling
- Preview and fast-pause guards
- Optional wait before tracking (seconds in or percent of the video, whichever comes first), so videos you skip past early never reach Trakt
- Sidebar with the playing show's artwork, Trakt status, recently watched posters and the offline sync queue
- A Traktina window (the ⤢ button in the sidebar) with everything in the sidebar plus Preferences: tracking wait, on-screen messages, account and debug log
- Fix match search with Trakt posters, so you can see you picked the right show

<p>
  <img src=".github/images/sidebar.jpg" width="270" alt="Traktina sidebar playing Severance: artwork, Trakt status, a watch waiting to sync and recently watched posters">
  <img src=".github/images/fix-match.jpg" width="270" alt="Fix match: searching Trakt for Game Changer, with a poster beside each result">
  <img src=".github/images/sign-in.jpg" width="270" alt="Signing in: the code to enter at trakt.tv/activate">
</p>

<img src=".github/images/window.jpg" width="830" alt="The Traktina window: artwork across the top, recently watched posters, the sync queue and Preferences">

## Todo

- Cache playback locally when a scrobble cannot be sent, then retry or reconcile it later
- Add a manual search / correction flow in the sidebar for cases where a file is misidentified
- Show when a plugin update is available in the sidebar
- Show recent scrobble history in the sidebar with option to remove incorrect scrobbles

## Development

Traktina signs in through its own Trakt API app. Create one at [trakt.tv/oauth/applications](https://trakt.tv/oauth/applications) with the redirect URI `urn:ietf:wg:oauth:2.0:oob`, then put its keys in a local file that git ignores:

```bash
cp trakt-keys.example.json trakt-keys.local.json
# fill in client_id and client_secret
```

The build scripts write the keys into the staged plugin only. Without the file the plugin still builds, and you can enter keys in the plugin preferences instead. `pack-release.sh` refuses to package without them.

Stage the plugin for local testing:

```bash
./scripts/stage-plugin.sh
```

Link it into IINA:

```bash
/Applications/IINA.app/Contents/MacOS/iina-plugin link "$(pwd)/.build/traktina.iinaplugin"
```

Run the tests:

```bash
./scripts/test.sh
```

Build a release package locally:

```bash
./scripts/pack-release.sh
```

### Releases

GitHub Actions (`.github/workflows/ci.yml`) runs the tests on every pull request and push to `main`. After a merge to `main` it also releases, based on the commit messages since the last `vX.Y.Z` tag:

- any `feat:` commit bumps the minor version (0.2.0 → 0.3.0)
- otherwise any `fix:` commit bumps the patch version (0.2.0 → 0.2.1)
- `docs:`, `chore:`, `test:`, `ci:` and other commits make no release

A release writes the version into `Info.json` (plus `ghVersion`, a whole number IINA uses to detect updates: 0.3.1 → 301) and `main.js`, commits it to `main` as `chore: release X.Y.Z`, tags it, builds the plugin with the `TRAKT_CLIENT_ID` repository secret, and publishes a GitHub release with the `.iinaplgz` attached. IINA picks it up from there.

## Notes

- Tokens are stored in the macOS keychain when possible, with an `@data` fallback during development.
- Search results are cached in `@data/trakt-cache.json`.
- Debug logs are written to `@data/debug.log`.
- Log file location in disk (for debugging): `"$HOME/Library/Application Support/com.colliderli.iina/plugins/.data/io.github.kuameh.iinatraktscrobbler/debug.log"`

## Trakt notice

Traktina (Trakt for IINA) uses Trakt but is not endorsed or certified by Trakt.

See [PRIVACY.md](PRIVACY.md) for what the plugin sends to Trakt and what stays on your Mac.

## Acknowledgements

Forked from [i3p9/iina-trakt-scrobbler](https://github.com/i3p9/iina-trakt-scrobbler) by Fahim. Inspired by [trakt-scrobbler](https://github.com/iamkroot/trakt-scrobbler)
