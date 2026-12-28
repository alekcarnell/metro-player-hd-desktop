# Metro Player

A desktop media player for the music, videos, pictures and podcasts on your
computer, built as a tribute to the Zune software (2006 to 2012). Electron,
no framework, no build step.

Metro Player isn't affiliated with or endorsed by Microsoft.

## Run

```sh
npm install
npm start
```

On first run it watches your Music, Videos and Pictures folders. Add or remove
folders in settings, collection.

## Test

```sh
npm test                                   # unit tests for the main process
node scripts/make-fixtures.js /tmp/metro   # sample library (needs ffmpeg)
METRO_FIXTURES=/tmp/metro npm run smoke    # runs the app offscreen, saves screenshots
```

The smoke test plays a song, syncs an album to a temporary "player" folder,
walks every view, saves a screenshot of each to `$METRO_SHOTS` (default
`<tmp>/metro-shots`) and fails on any renderer error.

## Build

```sh
npm run dist:linux   # AppImage, .deb and .rpm (needs rpmbuild)
npm run dist:win     # Windows installer
```

The packages land in `dist/`. Their names carry no version, because the website links to
`releases/latest/download/<name>`: keep the names when attaching them to a GitHub release.
Attach `latest.yml` and `latest-linux.yml` too: the app reads them to find updates. Build all
the packages from one commit with the two commands above, so the checksums in them match, and
don't replace a file after publishing.
The icon is drawn in `build/icon.svg`; the PNGs beside it are rendered from it.

## What it does

- **Collection:** artists, albums and songs from tags (music-metadata), falling
  back to `Artist/Album/01 Title.ext` folder names. Embedded art, or
  `cover.jpg` / `folder.jpg` beside the files (for a file loose in the library's
  own folder, a picture with the same name). A cover added later is found on the
  next scan. Videos get a poster frame
  captured on first sight; pictures get cached thumbnails. Folders are
  watched for changes, except network shares (SMB, NFS, GNOME network
  mounts), where the server's changes can't be seen; rescan those instead.
- **Playback:** queue, shuffle, repeat, heart ratings, play counts, OS media
  keys (mediaSession), last session restored paused on launch.
- **Now playing:** album-art mosaic with the artist name drifting behind it,
  full-window video, and mixview (related artists come from genre tags). Its
  header uses the same grid as the main one, so the back arrow and pivots
  stay put.
- **Quickplay:** smart DJ, pins, new albums, history. Smart DJ skips songs
  rated *I don't like it*.
- **Podcasts:** subscribe by feed URL, episodes stream through the main
  process, resume where you stopped. An episode can be downloaded, and is then
  played from the file and can be synced. Downloads are ordinary files, in
  `<podcasts folder>/<series>/<date> <title>.mp3`; without a podcasts folder set,
  the first download makes `~/Podcasts` and uses that.
- **Sync:** point "my player" or "my phone" at any folder (USB drive, SD card,
  a phone mounted as storage) and drag music onto the icon to copy it into
  `Music/Artist/Album`. Pictures (or a whole picture folder) go into
  `Pictures/<folder>`, audiobooks into `Audiobooks/<folder>`, podcast episodes
  into `Podcasts/<series>` and videos into `Videos`. On an Android phone these are
  the phone's own `Pictures`, `Audiobooks`, `Podcasts` and `Movies` folders, also
  when you point at its `Music` folder. An audiobook's or podcast's cover goes along
  as `folder.jpg`; over Wi-Fi the phone's app keeps it. An episode that isn't
  downloaded yet is downloaded first.
  The disc icon builds a burn list that saves as an M3U
  playlist; the app doesn't burn discs itself.
  The device page's music shows the collection's artists, albums, songs and
  playlists that are on the device, and deletes songs from it (right-click or
  Delete); audiobooks and podcasts there work the same way. Over Wi-Fi the
  phone deletes them, and Android asks on the phone first for songs Metro
  Player didn't put there.
- **Wireless sync (in progress):** settings, devices, wireless sync turns on
  an HTTPS server on the local network (port 52740, or any free port) and
  pairs phones running Metro Player with a 10-character code typed on the
  phone (no 0, O, 1, I or L); the phone finds the computer over mDNS. Both sides use self-signed certificates and identify each other by
  fingerprint (mutual TLS); the code never crosses the network. Paired phones
  appear as icons in the bottom-left corner (lit while Metro Player is open on
  the phone); dropping music on one queues it, and the phone downloads it into
  Music/Artist/Album while Metro Player is open there. Protocol and security notes are at the top of
  `src/main/wireless.js`; the desktop's key is in `<userData>/wireless/`.
- **Social:** your listening stats: time listened, plays, streaks, the last
  30 days, time of day, day of the week, top artists, albums, songs and
  genres, and collection totals. Listening time is recorded from the first
  run of this version; play counts and ratings carry over.
- **Aurora:** a row of soft, pointed glows along the bottom, one per frequency
  band, that follow the audio spectrum (Web Audio analyser before the volume gain, so it follows the
  music rather than the volume). It fades in only while music plays, and is
  off during videos and with reduced motion on.
- **Compact mode:** shrinks the window to a small player.
- **Updates:** settings, general checks this repository's releases, downloads a newer version and
  restarts into it (`src/main/updates.js`). Nothing is checked until the button is pressed.
  The .deb and .rpm ask for the password.

## Layout

```
src/main/       main process
  main.js         window, app:// and media:// protocols, IPC
  library.js      folder scan, tags, art cache, watch
  podcasts.js     RSS feeds, and which episodes are on this computer
  downloads.js    downloading episodes
  devices.js      sync targets
  paths.js        path, range and file-type helpers
  netguard.js     which network addresses are private
  updates.js      checking for, downloading and installing updates
  store.js        JSON files in userData
src/preload/    the window.metro bridge
src/renderer/   index.html, css/app.css, js/*.js (ES modules; stats.js is the social page,
                aurora.js the bottom visualizer)
scripts/        smoke test and sample-library generator
test/           node --test unit tests
```

Data lives in the Electron userData folder (`~/.config/Metro Player` on
Linux): `state.json` (settings, ratings, pins, history, session),
`library.json`, `podcasts.json`, `art/` and `thumbs/`.

## Security

The renderer runs sandboxed with context isolation and a strict CSP. It
reaches files only as `media://lib/<kind>/<id>`, and the main process serves
only ids already in the library index, so a page can't ask for arbitrary
paths. Podcast audio is proxied by the main process; the renderer makes no
network requests, and the main process takes calls from the app's own page only.

A podcast feed from the internet can't send requests to this computer or the
home network (`src/main/netguard.js`); a feed that is on the home network can.
Feeds, artwork and downloaded episodes are cut off at a size limit, and only audio is
saved as an episode, under a name made safe for the disk. Wireless sync answers devices on
this computer's own networks only; how pairing works is at the top of
`src/main/wireless.js`. Packaged builds turn off Electron's ways of running other
code as the app (`electronFuses` in `electron-builder.yml`).

Updates come from GitHub over HTTPS and must match the SHA-512 in the release's `latest*.yml`.
The packages aren't signed, so what vouches for an update is the GitHub account that published it.

## Not done yet

- Editing tags, deleting files from the collection.

## License

Copyright (C) 2026 Alek Carnell

Metro Player is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License
as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
It comes with no warranty. See [LICENSE](LICENSE).

Open Sans is under the SIL Open Font License 1.1.
