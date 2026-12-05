# Privacy policy

Traktina (Trakt for IINA) is an IINA plugin that runs on your Mac. It has no server of its own, no analytics and no tracking. The only service it talks to is Trakt.

## What is sent to Trakt

When you connect your Trakt account and play a video in IINA, Traktina sends Trakt:

- The title, year, and season and episode number it reads from the file name, so Trakt can find the movie or show. The file name and its folder path never leave your Mac.
- Any title you type into the sidebar's match-correction search.
- Your playback progress (start, pause, stop) and, for plays recorded while you were offline, the time you watched them.

Trakt handles this data under [Trakt's privacy policy](https://trakt.tv/privacy).

## What stays on your Mac

- Your Trakt sign-in token, kept in the macOS keychain.
- A cache of Trakt search matches, plays waiting to sync while you're offline, a short list of recently synced plays, and a debug log. These are kept in IINA's plugin data folder (`~/Library/Application Support/com.colliderli.iina/plugins/.data/io.github.kuameh.iinatraktscrobbler/`).

Nothing here is shared with anyone. Signing out in the plugin removes the token, and uninstalling the plugin and deleting that folder removes everything else.

## Contact

Questions or concerns: open an issue at [github.com/Kuameh/traktina](https://github.com/Kuameh/traktina/issues).
