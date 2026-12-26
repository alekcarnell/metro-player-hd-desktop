'use strict';
// Playlists on devices. A playlist synced to a player or phone is an extended M3U file in
// UTF-8 (.m3u8), so the phone app and most other players can read it:
//
//   #EXTM3U
//   #PLAYLIST:Road trip
//   #EXTMETRO-ID:pl1a2b3c
//   #EXTINF:215,Artist - Title
//   ../Artist/Album/01 Song.mp3
//
// Paths are relative to the playlist file, with "/" between folders. #EXTMETRO-ID is the
// playlist's id in Metro Player, so a playlist renamed on the computer replaces its old file
// instead of leaving a second one. It's also what will let playlists made on the phone be told
// apart from synced ones once the phone can make its own (not built yet; see the phone app's
// library/Playlists.kt).
//
// Over USB the file goes in Music/Playlists/ on the device. Over Wi-Fi the phone is sent the
// list and writes the file itself, in Music/Metro Player/Playlists/.

const path = require('path');
const { safeName } = require('./paths');

const PLAYLIST_DIR = 'Playlists';
const ID_TAG = '#EXTMETRO-ID:';
const MAX_NAME = 120;

/** Where playlists go, relative to a device folder: Music/Playlists, or Playlists when the folder is itself Music. */
function playlistDirRel(root) {
    return path.basename(root || '').toLowerCase() === 'music' ? PLAYLIST_DIR : path.join('Music', PLAYLIST_DIR);
}

/** A playlist's file name: its name made safe for any file system, then .m3u8. */
function playlistFileName(name) {
    return `${safeName(String(name || '').slice(0, MAX_NAME), 'Playlist')}.m3u8`;
}

/** No line breaks in a value that sits on one line of the file. */
const oneLine = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();

/**
 * The text of a playlist file. entries: [{ path, duration, artist, title }] with path already
 * relative to the playlist file.
 */
function buildM3u8({ id, name }, entries) {
    const lines = ['#EXTM3U', `#PLAYLIST:${oneLine(name)}`];
    if (id) lines.push(ID_TAG + oneLine(id));
    for (const e of entries) {
        const secs = Number.isFinite(e.duration) && e.duration > 0 ? Math.round(e.duration) : -1;
        const who = oneLine(e.artist);
        lines.push(`#EXTINF:${secs},${who ? `${who} - ` : ''}${oneLine(e.title)}`, oneLine(e.path));
    }
    return lines.join('\n') + '\n';
}

/** The id written in a playlist file, or null. */
function idOf(text) {
    const line = String(text || '').split(/\r?\n/, 8).find((l) => l.startsWith(ID_TAG));
    return line ? line.slice(ID_TAG.length).trim() || null : null;
}

/** fileRel (relative to the device folder) as seen from dirRel, with "/" separators: "../Artist/Album/01.mp3". */
function relFrom(dirRel, fileRel) {
    return path.posix.relative(dirRel.split(path.sep).join('/'), fileRel.split(path.sep).join('/'));
}

/**
 * Playlists sent from the renderer: [{ id, name, ids }] with strings only, at most 500 playlists
 * and 50,000 songs each. Anything else is dropped.
 */
function cleanPlaylists(list) {
    if (!Array.isArray(list)) return [];
    return list.slice(0, 500)
        .filter((p) => p && typeof p.id === 'string' && p.id && typeof p.name === 'string' && Array.isArray(p.ids))
        .map((p) => ({
            id: p.id.slice(0, 64),
            name: oneLine(p.name).slice(0, MAX_NAME) || 'Playlist',
            ids: p.ids.filter((x) => typeof x === 'string').slice(0, 50000),
        }));
}

module.exports = { PLAYLIST_DIR, playlistDirRel, playlistFileName, buildM3u8, idOf, relFrom, cleanPlaylists };
