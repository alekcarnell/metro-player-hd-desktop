// The main area under the pivots: collection, quickplay, social (stats),
// settings and search.
import { $, esc, fmt, dur, plural, dateLabel, byName, bytes } from './util.js';
import { viewQuickplay } from './quickplay.js';
import { I } from './icons.js';
import { M, get, NO_GENRE, artFor, realArt, deviceLibrary, findPlaylist, favoritesPlaylist, bookLeft, chapterAt, episodeFile } from './model.js';
import { S, store, place } from './state.js';
import { listFilled, paintSel } from './select.js';
import { cur, P, SPEEDS, bookSpeed } from './player.js';
import { viewStats } from './stats.js';
import { ARTS } from './bgart.js';
import { devOf, connOf } from './devlist.js';
import { devicePicture, moveSync } from './phoneart.js';

export const LISTS = {};
/** Accent ids that were folded into another theme. */
const ACCENT_ALIAS = { green: 'blue' };
export const accentId = (id) => ACCENT_ALIAS[id] || id;
export const ACCENTS = [
    { id: 'magenta', a: '#ec008c', b: '#f7941d' }, { id: 'orange', a: '#f26522', b: '#ffc20e' },
    // Blue at the top of the gradient, green at the bottom. Replaced the separate blue and green themes.
    { id: 'blue', name: 'blue green', a: '#0091d9', b: '#5e9a12' },
    { id: 'violet', a: '#8a3ffc', b: '#ec008c' },
];

// ─── what the music views show ──────────────────────────────────────────────
// The collection, or on the device page only what's on that device.

const NONE = [];
let devLib = {};
/** The collection's artists, albums and songs that are on a device, kept until the collection or the device's songs change. */
function deviceLib(d) {
    if (devLib.key !== d.key || devLib.from !== M.songs || devLib.synced !== S.synced) {
        const mine = M.songs.filter((s) => S.synced[s.id]?.includes(d.key));
        devLib = { key: d.key, from: M.songs, synced: S.synced, lib: deviceLibrary(mine) };
    }
    return devLib.lib;
}

/** A device's playlists with the songs that are on it. unknown: the device gave only the name. */
function devicePlaylists(d) {
    const { byId } = deviceLib(d);
    return (S.devPls[d.key] || NONE).map((p) => {
        const ids = p.ids || (p.id && findPlaylist(p.id)?.ids) || null;
        return { id: p.id || `name:${p.name}`, name: p.name, fixed: true, unknown: !ids, ids: (ids || []).filter((id) => byId.has(id)) };
    }).sort((a, b) => byName(a.name, b.name));
}

const shownDevice = () => (S.pivot === 'device' ? devOf(S.dev) : null);
const lib = () => { const d = shownDevice(); return d ? deviceLib(d) : M; };
/** An artist, album or song by id, holding only what the page shows. */
const shown = (id) => lib().byId.get(id);
/** The song list's name in LISTS and select.js. */
const songListName = () => (S.pivot === 'device' ? 'device' : 'songs');
const shownPlaylist = (id) => { const d = shownDevice(); return d ? devicePlaylists(d).find((p) => p.id === id) || null : findPlaylist(id); };

/** On the device page, an album, artist or playlist means its songs on that device: "songs:a,b,c". */
export function shownRef(ref) {
    const d = shownDevice(), i = ref.indexOf(':'), kind = ref.slice(0, i), id = ref.slice(i + 1);
    if (!d || !['album', 'artist', 'playlist'].includes(kind)) return ref;
    const o = kind === 'playlist' ? shownPlaylist(id) : shown(id);
    const ids = !o ? [] : kind === 'playlist' ? o.ids : (kind === 'album' ? [o] : o.albums).flatMap((a) => a.songs.map((s) => s.id));
    return `songs:${ids.join(',')}`;
}

// ─── shared pieces ──────────────────────────────────────────────────────────

const genIO = new IntersectionObserver((entries) => {
    for (const e of entries) {
        if (!e.isIntersecting) continue;
        genIO.unobserve(e.target);
        const it = shown(e.target.dataset.gen) || get(e.target.dataset.gen);
        if (it) e.target.src = artFor(it);
    }
}, { rootMargin: '400px' });

export function hydrate(root = document) {
    root.querySelectorAll('img[data-gen]:not([src])').forEach((i) => genIO.observe(i));
}

// Covers here are small, so they use the main process's cached small copy of the art.
const small = (url) => url.replace(/^media:\/\/lib\/art\//, 'media://lib/artthumb/');

/** Cover <img>: real art loads lazily; generated art is drawn when scrolled near. */
export function img(it, attrs = '') {
    const real = realArt(it);
    return real
        ? `<img src="${esc(small(real))}" alt="" loading="lazy" decoding="async" draggable="false" ${attrs}>`
        : `<img data-gen="${esc(it.id)}" alt="" draggable="false" ${attrs}>`;
}

export function heart(id) {
    const r = store.ratings[id] || 0;
    const label = r > 0 ? 'Rated I like it' : r < 0 ? "Rated I don't like it" : 'Not rated';
    return `<button class="heart ${r > 0 ? 'r1' : r < 0 ? 'rn' : 'r0'}" data-heart="${esc(id)}" aria-label="${label}. Click to change the rating." title="${label}">${r < 0 ? I.broken : I.heart}</button>`;
}

/** Device column: shows when the song has been synced to a device. */
export function onDevice(id) {
    const keys = S.synced[id] || [];
    if (!keys.length) return `<span class="ondev" data-ondev="${esc(id)}"></span>`;
    const devs = keys.map(devOf).filter(Boolean);
    const label = esc(devs.map((d) => d.name).join(', ') || 'device');
    const kind = devs.length && devs.every((d) => d.kind === 'phone') ? 'phone' : 'device';
    return `<span class="ondev on" data-ondev="${esc(id)}" role="img" aria-label="${label}" title="${label}">${I[kind]}</span>`;
}

/** The device column for a playlist on the device being shown. */
function onThisDevice() {
    const d = devOf(S.dev), label = esc(d?.name || 'device');
    return `<span class="ondev on" role="img" aria-label="${label}" title="${label}">${I[d?.kind === 'phone' ? 'phone' : 'device']}</span>`;
}
const devHead = (cls) => `<span class="${cls}" title="On my player or my phone" aria-label="On device">${I.phone}</span>`;

/** Song-list header on the same grid as the rows, with icons over the heart and device columns. */
function songHead(label) {
    return `<div class="pane-h song-h"><span class="lbl">${label}</span><span class="ico" title="Rating" aria-label="Rating">${I.heart}</span><span class="ico" title="On my player or my phone" aria-label="On device">${I.phone}</span><span></span></div>`;
}

function songRow(s, showArtist, pidx) {
    return `<div class="row" data-ref="song:${esc(s.id)}"${pidx === undefined ? '' : ` data-pidx="${pidx}"`} tabindex="0" draggable="true"><span class="num"><i>${s.n ?? ''}</i>${I.play}</span><span class="title">${esc(s.title)}${showArtist ? `<em>${esc(s.who)}</em>` : ''}</span>${heart(s.id)}${onDevice(s.id)}<span class="len">${s.len ? fmt(s.len) : ''}</span></div>`;
}

function albumTile(al) {
    return `<div class="tile${place().album === al.id ? ' sel' : ''}" data-ref="album:${esc(al.id)}" tabindex="0" draggable="true" role="button" aria-label="${esc(al.title)} by ${esc(al.artist.name)}">
    <div class="art">${img(al)}<button class="hover-play" data-play="album:${esc(al.id)}" tabindex="-1" aria-label="Play ${esc(al.title)}" title="Play">${I.play}</button></div>
    <div class="cap"><div class="t">${esc(al.title)}</div><div class="s">${esc(al.artist.name)}</div></div></div>`;
}

/** Sizes the runtime column to the list's longest time, so the heart and device icons sit right beside it. */
// Digits are tabular, about 1ch each; the colon is roughly half that.
const lenW = (songs) => `calc(${songs.reduce((m, s) => Math.max(m, s.len ? fmt(s.len).length : 0), 4) - 0.4}ch)`;
function fitLen(host, songs) { host.parentElement.style.setProperty('--len-w', lenW(songs)); }

/** Render a long list in slices as the user scrolls toward the end. */
function chunked(host, items, render, size) {
    host._io?.disconnect();
    const list = host.dataset.list; // a song list keeps its selection
    if (list) listFilled(list, LISTS[list].map((s) => s.id));
    host.innerHTML = '';
    let i = 0;
    const sentinel = document.createElement('div');
    sentinel.className = 'sentinel';
    host.appendChild(sentinel);
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) add(); }, { rootMargin: '800px' });
    host._io = io;
    function add() {
        if (i >= items.length) return;
        // Only the new slice is prepared: going over the whole list each time slowed down long scrolls.
        const slice = document.createRange().createContextualFragment(items.slice(i, i + size).map(render).join(''));
        i += size;
        hydrate(slice);
        markPlaying(slice);
        if (list) paintSel(slice, list);
        host.insertBefore(slice, sentinel);
        if (i >= items.length) { io.disconnect(); sentinel.remove(); }
    }
    add();
    if (i < items.length) io.observe(sentinel);
}

export function markPlaying(root = document) {
    const c = cur();
    const id = c?.id, al = c?.kind === 'song' ? c.album.id : null, ar = c?.kind === 'song' ? c.artist.id : null;
    root.querySelectorAll('[data-ref]').forEach((el) => {
        const ref = el.dataset.ref, k = ref.slice(0, ref.indexOf(':')), i = ref.slice(ref.indexOf(':') + 1);
        el.classList.toggle('playing', i === id || (k === 'album' && i === al) || (k === 'artist' && i === ar && el.classList.contains('list-item')));
    });
}

/** One library's folders (see main/libraries.js), each with remove. */
function foldersList(type) {
    const list = store.libraries[type] || [];
    return list.length
        ? list.map((f) => `<div><code title="${esc(f)}">${esc(f)}</code><button class="link" data-lib="${type}" data-rmfolder="${esc(f)}">remove</button></div>`).join('')
        : '<div><span>No folders yet.</span></div>';
}

function hero(v, title, text, { folders = false, actions = true, type = 'music' } = {}) {
    const add = store.libraries.separate ? 'add a folder' : 'choose a folder';
    v.innerHTML = `<div class="hero"><h2>${title}</h2><p>${text}</p>${folders ? `<div class="folders">${foldersList(type)}</div>` : ''}
    ${actions ? `<div class="acts"><button class="btn primary" data-chooselib="${type}">${add}</button><button class="btn" data-act="rescan">update collection now</button></div>` : ''}</div>`;
}

// ─── dispatcher ─────────────────────────────────────────────────────────────

export function renderView() {
    const v = $('#view');
    v.scrollTop = 0;
    if (S.artist && !get(S.artist)) S.artist = null;
    if (S.album && !get(S.album)) S.album = null;
    if (S.genre && !get(S.genre)) S.genre = null;
    document.getElementById('app').classList.toggle('qp', S.pivot === 'quickplay');
    if (S.pivot === 'quickplay') viewQuickplay(v);
    else if (S.pivot === 'collection') {
        if (S.sub === 'videos') viewVideos(v);
        else if (S.sub === 'pictures') viewPictures(v);
        else if (S.sub === 'audiobooks') viewBooks(v);
        else if (S.sub === 'podcasts') viewPodcasts(v);
        else viewMusic(v);
    } else if (S.pivot === 'device') viewDevice(v);
    else if (S.pivot === 'social') viewStats(v);
    else if (S.pivot === 'settings') viewSettings(v);
    else if (S.pivot === 'search') viewSearch(v);
    hydrate(v);
    markPlaying(v);
}

/** Re-render after the library or a device changes without losing the user's place. */
export function refreshView() {
    const ids = ['artistList', 'genreList', 'plList', 'plSongs', 'albumGrid', 'songList'];
    const tops = ids.map((id) => document.getElementById(id)?.scrollTop || 0);
    renderView();
    ids.forEach((id, i) => { const el = document.getElementById(id); if (el) el.scrollTop = tops[i]; });
}

// ─── collection: music ──────────────────────────────────────────────────────

/** Width of the song column beside the albums, in px; 0 = the default share. */
export function setSongWidth(w) {
    const p = document.querySelector('.music .panes');
    if (!p) return;
    if (w > 0) p.style.setProperty('--song-w', `min(${Math.round(w)}px, 60%)`);
    else p.style.removeProperty('--song-w');
}

export const MVIEWS = ['artists', 'albums', 'songs', 'genres', 'playlists'];
const DEV_MVIEWS = ['artists', 'albums', 'songs', 'playlists'];
const NAME_SORTS = [['az', 'a-z'], ['za', 'z-a']];

/** Sort dropdown that saves its choice to settings[key]. */
function sortSelect(key, many, opts = NAME_SORTS) {
    const by = opts.some(([k]) => k === store.settings[key]) ? store.settings[key] : opts[0][0];
    return `<label class="sort"><span class="sr">Sort ${many}</span><select data-namesort="${key}">${opts.map(([k, l]) => `<option value="${k}"${by === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;
}

const counted = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Pane header: "12 ARTISTS  A-Z", with the sort in the dimmer colour. */
function leftHead(n, one, many, key, extra = '') {
    return `<div class="pane-h lhead"><span>${counted(n, one, many)}</span>${sortSelect(key, many)}${extra}</div>`;
}

/** A list already in A-Z order, flipped when its sort setting says Z-A. Unknown Genre stays last. */
function byNameSetting(list, key) {
    if (store.settings[key] !== 'za') return list;
    const out = list.slice().reverse();
    const i = out.findIndex((g) => g.name === NO_GENRE);
    if (i >= 0) out.push(out.splice(i, 1)[0]);
    return out;
}

const SORTS = [['added', 'by date added'], ['artist', 'by album artist'], ['title', 'by album title'], ['year', 'by release year']];
const SONG_SORTS = [['album', 'by album'], ['az', 'a-z'], ['za', 'z-a']];

function viewMusic(v) {
    if (!M.songs.length) {
        if (S.scanning) return hero(v, 'updating your collection', 'Metro Player is reading the folders below. Music appears here as soon as it’s found.', { folders: true, actions: false });
        return hero(v, 'your collection is empty', 'Metro Player looks for music in these folders. Add the folder where you keep your music, or copy music into one of these.', { folders: true });
    }
    renderMusic(v, MVIEWS);
}

/** The music views' nav, and the one picked in it. */
function renderMusic(v, views) {
    const at = place();
    if (!views.includes(at.mview)) at.mview = 'artists';
    const mnav = `<nav class="mnav" aria-label="Music views">${views.map((k) => `<button class="mv${at.mview === k ? ' on' : ''}" data-mview="${k}"${at.mview === k ? ' aria-current="page"' : ''}>${k}</button>`).join('')}</nav>`;
    const body = {
        artists: musicArtists, albums: musicAlbums, songs: musicSongs, genres: musicGenres, playlists: musicPlaylists,
    }[at.mview]();
    v.innerHTML = `<div class="music">${mnav}<div class="mbody">${body}</div></div>`;
    setSongWidth(store.settings.songPaneWidth);
    setPlaylistsWidth(store.settings.playlistPaneWidth);
    if (at.mview === 'artists') { fillArtists(); fillAlbums(); fillSongs(); }
    else if (at.mview === 'albums') { fillAlbums(); fillSongs(); }
    else if (at.mview === 'songs') fillAllSongs();
    else if (at.mview === 'genres') { fillGenres(); fillAlbums(); fillSongs(); }
    else fillPlaylist();
}

const albumsPane = () => `<section class="pane" aria-label="Albums"><div class="pane-h lhead"><span id="albumCount"></span>${sortSelect('albumSort', 'albums', SORTS)}</div>
      <div class="pane-b" id="albumGrid"><div class="agrid"></div></div></section>`;
const songsPane = () => `<section class="pane songs-pane" aria-label="Songs"><div class="splitter" role="separator" aria-orientation="vertical" aria-label="Resize the song list. Double-click to reset." tabindex="0"></div><div class="pane-h lhead"><span id="songCount"></span>${sortSelect('songSort', 'songs', SONG_SORTS)}</div><div class="pane-b" id="songList" data-list="${songListName()}"></div></section>`;

function musicArtists() {
    return `<div class="panes">
    <section class="pane" aria-label="Artists">${leftHead(lib().artists.length, 'artist', 'artists', 'artistSort')}<div class="pane-b" id="artistList"></div></section>
    ${albumsPane()}${songsPane()}</div>`;
}

function musicAlbums() {
    return `<div class="panes p2">${albumsPane()}${songsPane()}</div>`;
}

function musicGenres() {
    return `<div class="panes">
    <section class="pane" aria-label="Genres">${leftHead(M.genres.length, 'genre', 'genres', 'genreSort')}<div class="pane-b" id="genreList"></div></section>
    ${albumsPane()}${songsPane()}</div>`;
}

function musicSongs() {
    return `<section class="pane full" aria-label="Songs"><div class="pane-h song-h wide"><span class="lbl">songs <span class="n" id="songCount"></span></span><span class="col">artist</span><span class="col">album</span><span class="ico" title="Rating" aria-label="Rating">${I.heart}</span>${devHead('ico')}<span></span></div>
    <div class="pane-b" id="songList" data-list="${songListName()}"></div></section>`;
}

export function fillArtists() {
    const { artists } = lib(), { artist } = place();
    $('#artistList').innerHTML = `<button class="list-item${!artist ? ' sel' : ''}" data-artist="">all <span class="n">(${artists.length.toLocaleString()})</span></button>`
        + byNameSetting(artists, 'artistSort').map((a) => `<button class="list-item${artist === a.id ? ' sel' : ''}" data-ref="artist:${esc(a.id)}" data-artist="${esc(a.id)}" draggable="true">${esc(a.name)}</button>`).join('');
    markPlaying($('#artistList'));
}

export function fillGenres() {
    $('#genreList').innerHTML = `<button class="list-item${!S.genre ? ' sel' : ''}" data-genre="">all <span class="n">(${M.genres.length.toLocaleString()})</span></button>`
        + byNameSetting(M.genres, 'genreSort').map((g) => `<button class="list-item${S.genre === g.id ? ' sel' : ''}" data-ref="genre:${esc(g.id)}" data-genre="${esc(g.id)}" draggable="true">${esc(g.name)} <span class="n">(${g.songs.length.toLocaleString()})</span></button>`).join('');
}

/** The artist or genre picked in the left column, if this view has one. */
const pickedArtist = () => (place().mview === 'artists' && place().artist && shown(place().artist)) || null;
const pickedGenre = () => (place().mview === 'genres' && S.genre && get(S.genre)) || null;

export function scopeAlbums() {
    const ar = pickedArtist(), g = pickedGenre();
    const list = ar ? ar.albums.slice() : g ? g.albums.slice() : lib().albums.slice();
    const by = {
        added: (a, b) => b.added - a.added || byName(a.title, b.title),
        artist: (a, b) => byName(a.artist.name, b.artist.name) || (a.year || 0) - (b.year || 0),
        title: (a, b) => byName(a.title, b.title),
        year: (a, b) => (b.year || 0) - (a.year || 0) || byName(a.title, b.title),
    };
    return list.sort(by[store.settings.albumSort] || by.added);
}

export function fillAlbums() {
    const list = scopeAlbums();
    $('#albumCount').textContent = counted(list.length, 'album', 'albums');
    chunked($('#albumGrid .agrid'), list, albumTile, 120);
}

export function fillSongs() {
    if (place().mview === 'songs') return fillAllSongs();
    const one = place().album && shown(place().album);
    const ar = pickedArtist(), g = pickedGenre();
    const als = one ? [one] : ar ? ar.albums : scopeAlbums();
    const groups = als.map((a) => [a, g ? a.songs.filter((s) => s.genres.includes(g)) : a.songs]).filter(([, ss]) => ss.length);
    let list = groups.flatMap(([, ss]) => ss);
    const by = store.settings.songSort;
    if (by === 'az' || by === 'za') {
        list = list.slice().sort((a, b) => byName(a.title, b.title) || byName(a.who, b.who));
        if (by === 'za') list.reverse();
    }
    LISTS[songListName()] = list;
    fitLen($('#songList'), list);
    $('#songCount').textContent = counted(list.length, 'song', 'songs');
    if (by === 'az' || by === 'za') return chunked($('#songList'), list, (s) => songRow(s, !ar), 200);
    chunked($('#songList'), groups, ([a, ss]) => {
        const meta = [a.year, ar ? '' : esc(a.artist.name)].filter(Boolean).join('  ·  ');
        return `<div class="grp"><b>${esc(a.title)}</b> <span>${meta}</span></div>${ss.map((s) => songRow(s, s.who !== a.artist.name)).join('')}`;
    }, 25);
}

function wideRow(s) {
    return `<div class="row wide" data-ref="song:${esc(s.id)}" tabindex="0" draggable="true"><span class="num">${I.play}</span><span class="title">${esc(s.title)}</span><span class="col">${esc(s.who)}</span><span class="col">${esc(s.album.title)}</span>${heart(s.id)}${onDevice(s.id)}<span class="len">${s.len ? fmt(s.len) : ''}</span></div>`;
}

// Every song A-Z, kept until the library is rebuilt or the device's songs change (a new songs array): sorting 45k takes ~0.15 s.
let allSorted = { from: null, list: [] };
function fillAllSongs() {
    const { songs } = lib();
    if (allSorted.from !== songs) allSorted = { from: songs, list: songs.slice().sort((a, b) => byName(a.title, b.title) || byName(a.who, b.who)) };
    const list = allSorted.list;
    LISTS[songListName()] = list;
    fitLen($('#songList'), list);
    $('#songCount').textContent = `${list.length.toLocaleString()}  ·  ${dur(list.reduce((t, s) => t + s.len, 0))}`;
    chunked($('#songList'), list, wideRow, 200);
}

// ─── collection: music: playlists ───────────────────────────────────────────
// Zune's playlists view (MUSICLIBRARY, PLAYLISTSPANEL, PLAYLISTCONTENTSPANEL and PLAYLISTDETAILSPANEL):
// the list, the open playlist's songs, and its details on the right. Click a column's header to sort
// by it; opening another playlist goes back to song-number order. Songs can be dragged up and down
// the list while it's in that order; see app.js and playlists.js.

/** The devices a playlist has been synced to, as an icon like the songs' device column. */
function plOnDevice(id) {
    const devs = S.devs.filter((d) => d.usb?.playlists?.some((p) => p.id === id) || d.wifi?.playlists?.some((p) => p.id === id));
    if (!devs.length) return '<span class="ondev"></span>';
    const label = esc(devs.map((d) => d.name).join(', '));
    return `<span class="ondev on" role="img" aria-label="${label}" title="${label}">${I[devs.every((d) => d.kind === 'phone') ? 'phone' : 'device']}</span>`;
}

function musicPlaylists() {
    const d = shownDevice(), at = place();
    const pls = d ? devicePlaylists(d) : [favoritesPlaylist(), ...store.playlists.slice().sort((a, b) => byName(a.name, b.name))]; // favorites always first
    if (at.playlist && !pls.some((p) => p.id === at.playlist)) at.playlist = null;
    if (!at.playlist && pls.length) at.playlist = pls[0].id;
    // data-playlist takes drops, so a device's playlists go by data-devpl.
    const item = (p) => `<button class="list-item pl-item${at.playlist === p.id ? ' sel' : ''}" data-${d ? 'devpl' : 'playlist'}="${esc(p.id)}" data-ref="playlist:${esc(p.id)}" draggable="${!d || p.ids.length > 0}" title="${esc(p.name)}"><span class="pl-n">${esc(p.name)}</span>${d ? onThisDevice() : plOnDevice(p.id)}</button>`;
    return `<div class="plv${d ? ' nodetails' : ''}">
    <section class="pane pl-lists" aria-label="Playlists"><div class="pane-h pl-h"><span class="pl-n">${counted(pls.length, 'playlist', 'playlists')}</span>${devHead('ico')}</div>
      <div class="pane-b" id="plList">${pls.map(item).join('')}</div>
      ${d ? '' : '<div class="pl-create"><button class="zbtn" data-act="plnew">new playlist</button></div>'}</section>
    <section class="pane full pl-songs" aria-label="Playlist"><div class="splitter" data-split="playlists" role="separator" aria-orientation="vertical" aria-label="Resize the playlists. Double-click to reset." tabindex="0"></div><div class="pl-pane" id="plPane"></div></section>${d ? '' : '<section class="pane pl-details" aria-label="Details" id="plDetails"></section>'}</div>`;
}

/** Width of the list of playlists; 0 for Zune's default (a tenth of the view, at least 115px). */
export function setPlaylistsWidth(w) {
    const p = document.querySelector('.plv');
    if (!p) return;
    if (w > 0) p.style.setProperty('--pl-w', `min(${Math.round(w)}px, 40%)`);
    else p.style.removeProperty('--pl-w');
}

/** Zune's length: "1 hr 4 min", "23 min 5 sec". */
function lengthLabel(secs) {
    const t = Math.round(secs), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60);
    return h ? `${h} hr ${m} min` : `${m} min ${t % 60} sec`;
}

// The songs' columns: what each sorts by. "n" is the song number, the playlist's own order.
const PL_COLS = {
    n: ['#', (a, b) => a.at - b.at],
    title: ['song', (a, b) => byName(a.s.title, b.s.title)],
    artist: ['artist', (a, b) => byName(a.s.who, b.s.who)],
    album: ['album', (a, b) => byName(a.s.album.title, b.s.album.title)],
    len: ['length', (a, b) => a.s.len - b.s.len],
    rating: ['rating', (a, b) => Math.sign(store.ratings[b.s.id] || 0) - Math.sign(store.ratings[a.s.id] || 0)],
};

/** Sorts the open playlist by a column, or turns the order round if it's sorted by it already. */
export function sortPlaylist(by) {
    if (!PL_COLS[by]) return;
    const at = place();
    at.plSort = { id: at.playlist, by, desc: at.plSort?.by === by && !at.plSort.desc };
    fillPlaylist();
}

/** Whether the open playlist shows in its own order, so songs can be moved. */
export const inSongOrder = () => { const { plSort } = place(); return !plSort || (plSort.by === 'n' && !plSort.desc); };

function plHead() {
    const { by, desc } = place().plSort;
    const col = (k) => {
        const on = by === k, name = PL_COLS[k][0];
        return `<button class="pl-c c-${k}${on ? ' on' : ''}" data-plsort="${k}" aria-label="Sort by ${k === 'n' ? 'song number' : name}${on ? (desc ? ', descending' : ', ascending') : ''}">${k === 'rating' ? I.heart : name}</button>`;
    };
    return `<div class="pane-h pl-row pl-cols"><span></span>${Object.keys(PL_COLS).map(col).join('')}${devHead('pl-c c-dev')}</div>`;
}

function plRow({ s, at }) {
    return `<div class="row pl-row" data-ref="song:${esc(s.id)}" data-pidx="${at}" tabindex="0" draggable="true"><i class="pl-np" aria-hidden="true"></i><span class="c-n">${at + 1}</span><span class="title">${esc(s.title)}</span><span class="cell">${esc(s.who)}</span><span class="cell">${esc(s.album.title)}</span><span class="c-len">${s.len ? fmt(s.len) : ''}</span>${heart(s.id)}${onDevice(s.id)}</div>`;
}

export function fillPlaylist() {
    const host = $('#plPane'), info = $('#plDetails'); // the device page has no details
    if (!host) return;
    const at = place(), onDev = S.pivot === 'device', name = onDev ? 'device' : 'playlist';
    const p = at.playlist && shownPlaylist(at.playlist);
    if (!p) {
        host.innerHTML = onDev ? '<p class="pl-empty">No playlists</p>' : '';
        if (info) info.innerHTML = '';
        LISTS[name] = [];
        if (onDev) listFilled(name, []);
        return;
    }
    if (at.plSort?.id !== p.id) at.plSort = { id: p.id, by: 'n', desc: false };
    // Rows carry their place in the playlist, so a song that's on it twice is moved or removed at the right place.
    const rows = p.ids.map((id, n) => ({ s: get(id), at: n })).filter((r) => r.s?.kind === 'song');
    const cmp = PL_COLS[at.plSort.by][1], way = at.plSort.desc ? -1 : 1;
    rows.sort((a, b) => way * cmp(a, b) || a.at - b.at);
    LISTS[name] = rows.map((r) => r.s); // plays in the order shown
    listFilled(name, rows.map((r) => r.s.id), rows.map((r) => String(r.at)), `${p.id} ${p.ids.join()}`);
    const total = rows.reduce((t, r) => t + r.s.len, 0);
    if (info) info.innerHTML = `<div class="pane-h">details</div>
      <div class="pl-tile" data-ref="playlist:${esc(p.id)}" draggable="true"><span class="pl-tt"><b>${esc(p.name)}</b><span>playlist</span></span></div>
      <h2 class="pl-title" title="${esc(p.name)}">${esc(p.name)}</h2><p class="pl-meta">${plural(rows.length, 'song')}</p>${total ? `<p class="pl-meta">${lengthLabel(total)}</p>` : ''}`;
    host.innerHTML = `${rows.length ? plHead() : ''}<div class="pane-b" id="plSongs" data-list="${name}"${p.fixed ? '' : ` data-pldrop="${esc(p.id)}"`}>${rows.map(plRow).join('') || `<p class="pl-empty">${p.unknown ? 'Song list unavailable' : 'This playlist is empty.'}</p>`}</div>`;
    paintSel(host, name);
    markPlaying(host);
}

// ─── collection: videos ─────────────────────────────────────────────────────

function viewVideos(v) {
    if (!M.videos.length) return hero(v, 'no videos yet', 'Metro Player shows the videos in these folders.', { folders: true, type: 'videos' });
    const folders = ['all', ...new Set(M.videos.map((x) => x.folder))];
    if (!folders.includes(S.vfolder)) S.vfolder = 'all';
    const list = M.videos.filter((x) => S.vfolder === 'all' || x.folder === S.vfolder);
    LISTS.videos = list;
    v.innerHTML = `<section class="pane" style="height:100%"><div class="pane-h"><div class="minipivots">${folders.map((f) => `<button class="minipivot${S.vfolder === f ? ' on' : ''}" data-vfolder="${esc(f)}">${esc(f)}</button>`).join('')}</div><span class="grow"></span><span class="n">${plural(list.length, 'video')}</span></div>
    <div class="pane-b"><div class="vgrid">${list.map((x) => `<div class="vtile" data-ref="video:${esc(x.id)}" tabindex="0" role="button" draggable="true" aria-label="Play ${esc(x.title)}">
      <div class="vart">${img(x, `data-thumb="${esc(x.id)}"`)}${x.len ? `<span class="dur">${fmt(x.len)}</span>` : ''}<span class="hover-play" aria-hidden="true">${I.play}</span></div>
      <div class="cap"><div class="t">${esc(x.title)}</div><div class="s">${esc(x.folder)}</div></div></div>`).join('')}</div></div></section>`;
}

// ─── collection: pictures ───────────────────────────────────────────────────

function viewPictures(v) {
    if (!M.pictureFolders.length) return hero(v, 'no pictures yet', 'Metro Player shows the pictures in these folders.', { folders: true, type: 'pictures' });
    if (S.folder >= M.pictureFolders.length) S.folder = 0;
    const f = M.pictureFolders[S.folder];
    v.innerHTML = `<div class="two"><section class="pane"><div class="pane-h">folders <span class="n">${M.pictureFolders.length}</span></div><div class="pane-b">${M.pictureFolders.map((x, i) => `<button class="list-item${i === S.folder ? ' sel' : ''}" data-folder="${i}" data-ref="pfolder:${esc(x.id)}" draggable="true">${esc(x.title)} <span class="n">(${x.pics.length.toLocaleString()})</span></button>`).join('')}</div></section>
    <section class="pane"><div class="pane-h">${esc(f.title)} <span class="n">${plural(f.pics.length, 'picture')}</span><span class="grow"></span><button class="link" data-act="slideshow">play slide show</button></div><div class="pane-b"><div class="pgrid" id="pgrid"></div></div></section></div>`;
    chunked($('#pgrid'), f.pics.map((p, i) => [p, i]), ([p, i]) => `<button class="ptile" data-pic="${i}" data-ref="picture:${esc(p.id)}" draggable="true" aria-label="Open ${esc(p.name)}"><img src="${p.thumb}" alt="" loading="lazy" draggable="false"></button>`, 200);
}

// ─── collection: audiobooks ─────────────────────────────────────────────────

/** "3 hr 10 min left", "finished", or the book's length before it's started. */
function bookState(b) {
    if (store.books?.[b.id]?.done) return 'finished';
    const left = bookLeft(b);
    return left === null ? dur(b.len) : `${dur(left)} left`;
}

function viewBooks(v) {
    if (!M.books.length) return hero(v, 'no audiobooks yet', 'Metro Player shows the audiobooks in these folders.', { folders: true, type: 'audiobooks' });
    showBooks(v, M.books);
}

/** The books given on the left, the chosen one's chapters on the right. */
function showBooks(v, books) {
    const b = books.find((x) => x.id === S.book) || books[0];
    S.book = b.id;
    const started = Boolean(store.books?.[b.id]) && !store.books[b.id].done;
    const speed = bookSpeed();
    LISTS.chapters = b.chapters;
    v.innerHTML = `<div class="two"><section class="pane"><div class="pane-h">books <span class="n">${books.length}</span></div>
    <div class="pane-b">${books.map((x) => `<button class="pod-item${x === b ? ' sel' : ''}" data-book="${esc(x.id)}" data-ref="book:${esc(x.id)}" draggable="true">${img(x)}<span><b>${esc(x.title)}</b><span>${esc(bookState(x))}</span></span></button>`).join('')}</div></section>
    <section class="pane"><div class="pod-head">${img(b)}<div><h2>${esc(b.title)}</h2>${b.author ? `<p class="by">${esc(b.author)}</p>` : ''}<p>${esc(bookState(b))}</p>
      <div class="acts book-acts"><button class="btn primary" data-act="bookplay">${started ? 'resume' : 'play'}</button>
      <label class="sort"><span class="sr">Speed</span><select data-bookspeed>${SPEEDS.map((r) => `<option value="${r}"${r === speed ? ' selected' : ''}>${r}×</option>`).join('')}</select></label></div></div></div>
    <div class="pane-h">chapters <span class="n">${b.chapters.length}</span></div>
    <div class="pane-b" id="chapterList">${b.chapters.map((c, k) => {
        const next = b.chapters[k + 1];
        const len = (next && next.part === c.part ? next.start : c.part.len) - c.start;
        return `<div class="row ch" data-chapter="${k}" tabindex="0"><span class="num"><i>${k + 1}</i>${I.play}</span><span class="title">${esc(c.title)}</span><span class="len">${len > 0 ? fmt(len) : ''}</span></div>`;
    }).join('')}</div></section></div>`;
    markChapter();
}

/** Highlights the chapter playing now, when its book is showing. */
export function markChapter() {
    const host = document.getElementById('chapterList');
    if (!host) return;
    const c = cur(), b = get(S.book);
    let at = -1;
    if (c?.kind === 'part' && c.book === b) {
        const k = chapterAt(c, P.pos);
        at = b.chapters.findIndex((x) => x.part === c && x.i === (k ?? 0));
    }
    if (host.dataset.at === String(at)) return;
    host.dataset.at = String(at);
    host.querySelectorAll('.row.playing').forEach((r) => r.classList.remove('playing'));
    host.children[at]?.classList.add('playing');
}

// ─── collection: podcasts ───────────────────────────────────────────────────

const podForm = () => `<form class="pod-add" id="podForm"><label class="sr" for="podUrl">Podcast feed address</label><input id="podUrl" type="url" placeholder="paste podcast feed" autocomplete="off" spellcheck="false"><button class="btn" type="submit">subscribe</button></form><div class="pod-msg" id="podMsg" aria-live="polite"></div>`;

export function epLength(e) {
    const pos = store.positions[e.id];
    if (pos && e.len && !e.played) return `${Math.max(1, Math.round((e.len - pos) / 60))} min left`;
    return e.len ? fmt(e.len) : '';
}

/** An episode's download: a button to start it, how far it's got (click to stop), or a mark that it's here. */
export function dlCell(e) {
    const d = S.downloads[e.id];
    if (e.local || e.video) return '<span></span>';
    if (d) {
        const got = d.total ? Math.min(100, (d.done / d.total) * 100) : 0;
        return `<button class="dl busy" data-dl="${esc(e.id)}" aria-label="Stop download" title="Stop download${d.total ? `  ${Math.floor(got)}%` : ''}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle class="all" cx="12" cy="12" r="8"/><circle class="got" cx="12" cy="12" r="8" pathLength="100" stroke-dasharray="${got.toFixed(1)} 100"/><path class="f" d="M9.5 9.5h5v5h-5z"/></svg></button>`;
    }
    if (e.file) return `<span class="dl on" data-dl="${esc(e.id)}" role="img" aria-label="Downloaded" title="Downloaded">${I.download}</span>`;
    return `<button class="dl" data-dl="${esc(e.id)}" aria-label="Download" title="Download">${I.download}</button>`;
}

const epRow = (e) => `<div class="row ep" data-ref="episode:${esc(e.id)}" tabindex="0"${e.video ? '' : ' draggable="true"'} title="${esc(e.summary || '')}"><span>${e.played ? '' : '<i class="dot" title="Not played"></i>'}</span><span class="title">${esc(e.title)}</span>${dlCell(e)}${onDevice(episodeFile(e) || '')}<span class="date">${dateLabel(e.date)}</span><span class="len">${epLength(e)}</span></div>`;

function viewPodcasts(v) {
    const pods = M.podcasts;
    if (!pods.length) {
        v.innerHTML = `<div class="hero"><h2>no podcasts yet</h2>${podForm()}</div>`;
        return;
    }
    if (S.pod >= pods.length) S.pod = 0;
    showPodcasts(v, pods, S.pod, `<span class="grow"></span><button class="link" data-act="podrefresh">check for new episodes</button></div>${podForm()}`);
}

/** The series given on the left, the chosen one's episodes on the right. */
function showPodcasts(v, pods, at, head) {
    const p = pods[at];
    LISTS.eps = p.eps;
    const unplayed = (x) => x.eps.filter((e) => !e.played).length;
    v.innerHTML = `<div class="two"><section class="pane"><div class="pane-h">series <span class="n">${pods.length}</span>${head}
    <div class="pane-b">${pods.map((x, i) => { const n = unplayed(x); return `<button class="pod-item${i === at ? ' sel' : ''}" data-pod="${i}" data-ref="podcast:${esc(x.id)}">${img(x)}<span><b>${esc(x.title)}</b><span class="${n ? 'new' : ''}">${n ? `${n} unplayed` : plural(x.eps.length, 'episode')}</span></span></button>`; }).join('')}</div></section>
    <section class="pane"><div class="pod-head">${img(p)}<div><h2>${esc(p.title)}</h2>${p.by ? `<p class="by">${esc(p.by)}</p>` : ''}<p>${esc(p.desc)}</p></div></div>
    <div class="pane-h">episodes <span class="n">${p.eps.length}</span></div>
    <div class="pane-b" data-list="eps">${p.eps.map(epRow).join('') || '<p class="empty">This feed has no episodes yet.</p>'}</div></section></div>`;
}

// ─── settings ───────────────────────────────────────────────────────────────

export function scanInfo() {
    if (S.scanning) return S.scanText || 'Updating your collection…';
    if (!M.lastScan) return '';
    const pics = M.pictureFolders.reduce((t, f) => t + f.pics.length, 0);
    return `Last updated ${new Date(M.lastScan.at).toLocaleString()}: ${plural(M.songs.length, 'song')}, ${plural(M.books.length, 'audiobook')}, ${plural(M.videos.length, 'video')}, ${plural(pics, 'picture')}.`;
}

const check = (id, key, label) => `<label class="check"><input type="checkbox" id="${id}" data-opt="${key}"${store.settings[key] ? ' checked' : ''}> ${label}</label>`;

// After Zune 4.8's settings (MANAGEMENT*.UIX): pivots software / device, a 184px column of caps
// categories with the selected one marked by Zune's arrow, its divider, the category's options to the
// right, and OK / CANCEL along the bottom.
export const SETTING_PANES = {
    software: [['collection', 'COLLECTION'], ['podcasts', 'PODCASTS'], ['display', 'DISPLAY'], ['general', 'GENERAL']],
    device: [['sync', 'SYNC OPTIONS'], ['wireless', 'WIRELESS SYNC']],
};

const label = (t) => `<h2 class="zs-label">${t}</h2>`;

function softwarePane(k) {
    const s = store.settings;
    if (k === 'podcasts') return `<section>${label('Playback')}${check('optResume', 'resumePodcasts', 'Resume episodes where you stopped')}</section>`;
    if (k === 'display') {
        return `<section>${label('Theme')}<div class="seg">${['system', 'light', 'dark'].map((t) => `<button data-theme-mode="${t}" aria-pressed="${s.theme === t}">${t === 'system' ? 'match system' : t}</button>`).join('')}</div></section>
        <section>${label('Background color')}
        <div class="swatches">${ACCENTS.map((a) => `<button class="swatch" data-accent="${a.id}" aria-pressed="${accentId(s.accent) === a.id}"><i style="background:linear-gradient(135deg,${a.a},${a.b})"></i>${a.name || a.id}</button>`).join('')}</div></section>
        <section>${label('Background')}${check('optRibbons', 'ribbons', 'Show background art')}
        <div class="swatches arts">${ARTS.map(([id, l]) => `<button class="swatch bgsw" data-bgart="${id}" aria-pressed="${(ARTS.some(([x]) => x === s.bgArt) ? s.bgArt : 'ribbons') === id}"><canvas data-artprev="${id}" aria-hidden="true"></canvas>${l}</button>`).join('')}</div></section>`;
    }
    if (k === 'general') {
        const views = [['quickplay', 'Quickplay'], ['collection', 'Collection'], ['social', 'Social']];
        const start = views.some(([x]) => x === s.startView) ? s.startView : 'collection';
        return `<section>${label('Startup view')}<p class="zs-body">Show this page when Metro Player opens:</p>
        <div class="zs-radios">${views.map(([x, l]) => `<label class="check"><input type="radio" name="startView" value="${x}"${start === x ? ' checked' : ''}> ${l}</label>`).join('')}</div></section>
        <section>${label('Warning messages')}<div class="acts"><button class="btn" data-act="resetwarnings"${s.hiddenWarnings?.length ? '' : ' disabled'}>RESET WARNING MESSAGES</button></div></section>
        <section>${label('Software updates')}<p class="zs-body" id="updText"></p>
        <div class="acts"><button class="btn" id="updBtn"></button></div></section>
        <section>${label('Sounds')}${check('optSounds', 'playSounds', 'Play sounds')}</section>
        <section>${label('Mini player')}${check('optOnTop', 'miniOnTop', 'Always on top')}</section>
        <section>${label('Smart DJ')}${check('optDj', 'djRelated', 'Include related artists')}</section>`;
    }
    return `${librariesSection()}
    <section>${label('Updates')}${check('optWatch', 'watch', 'Add new files automatically')}
    <div class="acts"><button class="btn" data-act="rescan">UPDATE NOW</button></div>
    <p class="zs-mini" id="scanInfo">${esc(scanInfo())}</p></section>`;
}

const LIBS = [['music', 'Music'], ['videos', 'Videos'], ['pictures', 'Pictures'], ['podcasts', 'Podcasts'], ['audiobooks', 'Audiobooks']];

/**
 * Zune's collection settings: by default one location per library, each with MANAGE; MANAGE
 * SEPARATELY gives every library its own list of monitored folders, and ALIGN FOLDERS goes back.
 */
function librariesSection() {
    const L = store.libraries;
    if (!L.separate) {
        return `<section>${label('Libraries')}<div class="zs-libs">${LIBS.map(([t, name]) => `<div class="zs-lib"><b>${name}</b>
        <code title="${esc(L[t][0] || '')}">${L[t][0] ? esc(L[t][0]) : '<span>None</span>'}</code><button class="btn" data-chooselib="${t}">MANAGE</button></div>`).join('')}</div>
        <div class="acts"><button class="btn" data-act="separate">MANAGE SEPARATELY</button></div></section>`;
    }
    const many = LIBS.some(([t]) => L[t].length > 1);
    const confirm = S.aligning && many
        ? `<div class="zs-confirm"><p>Each library keeps only its first folder.</p><div class="acts"><button class="btn" data-act="alignyes">CONTINUE</button><button class="btn" data-act="alignno">CANCEL</button></div></div>`
        : `<div class="acts"><button class="btn" data-act="${many ? 'align' : 'alignyes'}">ALIGN FOLDERS</button></div>`;
    return `<section>${label('Monitored folders')}${LIBS.map(([t, name]) => `<div class="zs-mon"><h3 class="zs-sublabel">${name}</h3>
    <div class="folders">${foldersList(t)}</div><div class="acts"><button class="btn" data-chooselib="${t}">ADD FOLDER</button></div></div>`).join('')}
    ${confirm}</section>`;
}

// What the update button says and does in each state (src/main/updates.js).
const UPDATE_STEPS = {
    idle: () => ['CHECK FOR UPDATES', 'updatecheck'],
    none: () => ['CHECK FOR UPDATES', 'updatecheck'],
    checking: () => ['CHECKING…'],
    available: (u) => [`INSTALL ${u.version}`, 'updateget'],
    downloading: (u) => [`DOWNLOADING… ${u.percent}%`],
    ready: () => ['RESTART TO UPDATE', 'updaterestart'],
    installing: () => ['INSTALLING…'],
};

/** Fills the software updates section, if it's on screen, from store.update. */
export function fillUpdate() {
    const btn = document.getElementById('updBtn');
    if (!btn) return;
    const u = store.update || { state: 'idle' };
    const [text, act] = UPDATE_STEPS[u.state](u);
    $('#updText').textContent = `Version ${store.version || ''}${u.state === 'none' ? '  ·  Up to date' : ''}`;
    btn.textContent = text;
    btn.dataset.act = act || '';
    btn.disabled = !u.supported || !act;
}

function devicePane(k) {
    if (k === 'wireless') {
        return `<section>${label('Wireless sync')}<label class="check"><input type="checkbox" id="optWireless"> Sync over WiFi</label>
        <p class="zs-mini" id="wlStatus"></p><div id="wlRows"></div>
        <div class="acts"><button class="btn" data-act="pairphone" id="pairBtn" disabled>PAIR A PHONE</button></div></section>`;
    }
    return `<section>${label('USB')}<div id="devRows"><div class="dev" data-devrow="device"></div><div class="dev" data-devrow="phone"></div></div></section>`;
}

function viewSettings(v) {
    const sub = SETTING_PANES[S.sub] ? S.sub : 'software';
    const panes = SETTING_PANES[sub];
    if (!panes.some(([k]) => k === S.spane)) S.spane = panes[0][0];
    if (!S.settingsWas) S.settingsWas = structuredClone(store.settings);
    v.innerHTML = `<div class="zsettings">
    <nav class="zs-menu" aria-label="Settings">${panes.map(([k, l]) => `<button class="${S.spane === k ? 'on' : ''}" data-spane="${k}"${S.spane === k ? ' aria-current="true"' : ''}>${l}</button>`).join('')}</nav>
    <div class="zs-pane spane">${sub === 'device' ? devicePane(S.spane) : softwarePane(S.spane)}</div>
    <div class="zs-foot"><button class="btn" data-act="settingsok">OK</button><button class="btn" data-act="settingscancel">CANCEL</button></div></div>`;
    fillUpdate();
    if (S.spane === 'display') document.dispatchEvent(new Event('artpreviews'));
    if (sub === 'device') {
        if (S.spane === 'sync') fillDeviceRows();
        else fillWireless();
    }
}

export async function fillDeviceRows() {
    for (const slot of ['device', 'phone']) {
        const row = document.querySelector(`[data-devrow="${slot}"]`);
        if (!row) continue;
        const d = await window.metro.deviceInfo(slot);
        const status = !d.configured ? 'Not set up'
            : !d.connected ? `Not connected  ·  ${d.path}`
                : `${bytes(d.free)} free of ${bytes(d.total)}  ·  ${d.path}`;
        const phones = d.configured ? (await window.metro.wirelessInfo()).phones : [];
        const link = phones.length ? `<select class="devlink" data-devlink="${slot}" aria-label="WiFi"><option value="">no WiFi</option>${phones.map((p) => `<option value="${esc(p.id)}"${d.wifi === p.id ? ' selected' : ''}>WiFi: ${esc(p.name)}</option>`).join('')}</select>` : '';
        row.innerHTML = `<i>${I[slot]}</i><div><b>${esc(d.name)}</b><span title="${esc(d.path || '')}">${esc(status)}</span></div>
        <div class="acts">${link}<button class="link" data-devchoose="${slot}">${d.configured ? 'change folder' : 'choose folder'}</button>${d.configured ? `<button class="link" data-devforget="${slot}">forget</button>` : ''}</div>`;
    }
}

const seenLabel = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function wirelessStatus(w) {
    if (!w.enabled) return 'Off.';
    if (!w.running) return w.error ? `Couldn’t start: ${w.error}` : 'Starting…';
    if (!w.addresses.length) return 'On, but this computer isn’t connected to a network.';
    return `On  ·  ${w.name}  ·  ${w.addresses[0]}, port ${w.port}`;
}

/** The WiFi section of the device sync page. Pass the info from a 'wireless:changed' event, or it's fetched. */
export async function fillWireless(info) {
    const rows = document.getElementById('wlRows');
    if (!rows) return;
    const w = info || await window.metro.wirelessInfo();
    $('#optWireless').checked = w.enabled;
    $('#pairBtn').disabled = !w.running;
    $('#wlStatus').textContent = wirelessStatus(w);
    rows.innerHTML = w.phones.map((p) => `<div class="dev"><i>${I.phone}</i><div><b>${esc(p.name)}</b><span>Paired ${dateLabel(p.pairedAt)}${p.lastSeen ? `  ·  last connected ${seenLabel(p.lastSeen)}` : ''}</span></div>
        <div class="acts"><button class="link" data-phoneforget="${esc(p.id)}">forget</button></div></div>`).join('');
}

// ─── device ─────────────────────────────────────────────────────────────────
// After the Zune software's device view: the device large with its name, what it holds, and a
// space-used gauge along the bottom; music and videos list what's on it.

/** The sync running to a device: { done, total, art }, or null. */
function syncOf(d) {
    const s = (d.usb?.connected && S.syncs[d.usb.slot]) || (d.wifi?.connected && S.syncs[`wifi:${d.wifi.id}`]) || null;
    return s && { done: s.done, total: s.total, art: small(artFor(get(s.id))) };
}

const devPic = (d) => devicePicture({ kind: d?.kind || 'device', screen: d?.screen, live: Boolean(connOf(d)), sync: d && syncOf(d) });

/** Brings the device page's picture up to date when a sync starts, moves on or ends. */
export function paintDevPic() {
    const pic = $('.dev-pic'), d = devOf(S.dev);
    if (pic && d && !moveSync(pic, syncOf(d))) pic.outerHTML = devPic(d);
}

/** Looks up the device's playlists, and shows them if they changed. */
async function loadDevicePlaylists(key) {
    const pls = await window.metro.devicePlaylists(key).catch(() => []);
    if (JSON.stringify(pls) === JSON.stringify(S.devPls[key] || [])) return;
    S.devPls[key] = pls;
    if (S.pivot === 'device' && S.dev === key && S.sub === 'music') refreshView();
}

function viewDevice(v) {
    const d = devOf(S.dev) || S.devs.find(connOf) || S.devs[0] || null;
    S.dev = d?.key || null;
    if (!d) {
        v.innerHTML = `<div class="devpage"><div class="dev-hero">${devPic(null)}<div class="dev-id">
        <h1 class="dev-name">device</h1><div class="dev-conn">not set up</div>
        <div class="dev-acts"><button class="btn primary" data-devchoose="device">choose folder</button><button class="btn" data-act="pairphone">pair a phone</button></div></div></div></div>`;
        return;
    }
    const mine = (x) => (S.synced[x.id] || []).includes(d.key);
    loadDevicePlaylists(d.key);
    if (S.sub === 'music') return deviceMusic(v, d);
    if (S.sub === 'videos') return deviceVideos(v, M.videos.filter(mine));
    const books = M.books.filter((b) => b.parts.some(mine));
    if (S.sub === 'audiobooks') {
        if (books.length) return showBooks(v, books);
        v.innerHTML = '<p class="empty">No audiobooks</p>';
        return;
    }
    const pods = M.podcasts.map((p) => ({ ...p, eps: p.eps.filter((e) => mine({ id: episodeFile(e) })) })).filter((p) => p.eps.length);
    if (S.sub === 'podcasts') {
        if (pods.length) return showPodcasts(v, pods, Math.max(0, pods.findIndex((p) => p.id === S.devPod)), '</div>');
        v.innerHTML = '<p class="empty">No podcasts</p>';
        return;
    }
    const u = d.usb, conn = connOf(d);
    const songs = deviceLib(d).songs.length, videos = M.videos.filter(mine).length, eps = pods.reduce((t, p) => t + p.eps.length, 0);
    let state = '';
    if (u?.scanning || d.wifi?.scanning) state = 'checking';
    else if (d.wifi?.queued) state = `${d.wifi.queued.toLocaleString()} waiting`;
    else if (d.wifi?.lastError && !u?.connected) state = d.wifi.lastError;
    v.innerHTML = `<div class="devpage">
    <div class="dev-hero">
      ${devPic(d)}
      <div class="dev-id">
        <h1 class="dev-name">${esc(d.name)}</h1>
        <div class="dev-conn">${conn || 'not connected'}</div>
        <div class="dev-state"${u ? ` data-scanpct="${u.slot}"` : ''}>${esc(state)}</div>
        <div class="dev-counts"><div><b>${songs.toLocaleString()}</b>${songs === 1 ? 'song' : 'songs'}</div><div><b>${videos.toLocaleString()}</b>${videos === 1 ? 'video' : 'videos'}</div><div><b>${books.length.toLocaleString()}</b>${books.length === 1 ? 'audiobook' : 'audiobooks'}</div><div><b>${eps.toLocaleString()}</b>${eps === 1 ? 'episode' : 'episodes'}</div></div>
        <div class="dev-acts">${u?.connected ? `<button class="link" data-devscan="${u.slot}"${u.scanning ? ' disabled' : ''}>rescan</button>` : d.wifi?.connected ? `<button class="link" data-wlscan="${esc(d.wifi.id)}"${d.wifi.scanning ? ' disabled' : ''}>rescan</button>` : ''}${u && !u.connected ? `<button class="link" data-devchoose="${u.slot}">change folder</button>` : ''}<button class="link" data-act="syncoptions">sync options</button></div>
      </div>
    </div>
    ${gauge(u?.total ? u : d.wifi?.space)}</div>`;
}

/** Total space used, split like the Zune gauge: music, videos, pictures, audiobooks, podcasts, other files, free. */
function gauge(u) {
    if (!u?.total) return '';
    const music = u.musicBytes || 0, video = u.videoBytes || 0, pics = u.pictureBytes || 0, books = u.bookBytes || 0, pods = u.podcastBytes || 0, free = u.free || 0;
    const other = Math.max(0, u.total - free - music - video - pics - books - pods);
    const parts = [['music', music, 'var(--accent)'], ['videos', video, 'var(--flame)'], ['pictures', pics, 'var(--zblue)'], ['audiobooks', books, 'var(--zgreen)'], ['podcasts', pods, 'var(--zteal)'], ['other', other, 'var(--mute)'], ['free', free, 'var(--faint)']];
    const w = (n) => `${((n / u.total) * 100).toFixed(2)}%`;
    return `<div class="gauge"><div class="gauge-bar">${parts.map(([k, n, c]) => (n ? `<i style="width:${w(n)};background:${c}" title="${k}  ${bytes(n)}"></i>` : '')).join('')}</div>
    <div class="gauge-key">${parts.map(([k, n, c]) => `<span><i style="background:${c}"></i>${k} <b>${bytes(n)}</b></span>`).join('')}<span class="gauge-tot">${bytes(u.total)}</span></div></div>`;
}

/** A device's music, in the collection's artists, albums, songs and playlists views. */
function deviceMusic(v, d) {
    if (!deviceLib(d).songs.length && !devicePlaylists(d).length) {
        v.innerHTML = '<p class="empty">No songs</p>';
        LISTS.device = [];
        listFilled('device', []);
        return;
    }
    if (!shown(S.dnav.artist)) S.dnav.artist = null;
    if (!shown(S.dnav.album)) S.dnav.album = null;
    renderMusic(v, DEV_MVIEWS);
}

function deviceVideos(v, list) {
    LISTS.devvideos = list;
    v.innerHTML = `<section class="pane" style="height:100%"><div class="pane-h"><span class="grow"></span><span class="n">${plural(list.length, 'video')}</span></div>
    <div class="pane-b">${list.length ? `<div class="vgrid">${list.map((x) => `<div class="vtile" data-ref="video:${esc(x.id)}" tabindex="0" role="button" draggable="true" aria-label="Play ${esc(x.title)}">
      <div class="vart">${img(x, `data-thumb="${esc(x.id)}"`)}${x.len ? `<span class="dur">${fmt(x.len)}</span>` : ''}<span class="hover-play" aria-hidden="true">${I.play}</span></div>
      <div class="cap"><div class="t">${esc(x.title)}</div><div class="s">${esc(x.folder)}</div></div></div>`).join('')}</div>` : '<p class="empty">No videos</p>'}</div></section>`;
}

// ─── search ─────────────────────────────────────────────────────────────────

function viewSearch(v) {
    const q = S.search.trim().toLowerCase();
    const ar = M.artists.filter((a) => a.name.toLowerCase().includes(q)).slice(0, 200);
    const al = M.albums.filter((a) => a.title.toLowerCase().includes(q) || a.artist.name.toLowerCase().includes(q)).slice(0, 200);
    const sg = M.songs.filter((s) => s.title.toLowerCase().includes(q) || s.who.toLowerCase().includes(q)).slice(0, 300);
    LISTS.search = sg;
    listFilled('search', sg.map((s) => s.id));
    if (!ar.length && !al.length && !sg.length) {
        v.innerHTML = `<p class="empty">No results for “${esc(S.search)}” in your collection. Check the spelling, or search for an artist, album or song title.</p>`;
        return;
    }
    v.innerHTML = `<div class="panes">
    <section class="pane"><div class="pane-h">artists <span class="n">${ar.length}</span></div><div class="pane-b">${ar.map((a) => `<button class="list-item" data-ref="artist:${esc(a.id)}" data-goartist="${esc(a.id)}" draggable="true">${esc(a.name)}</button>`).join('') || '<p class="empty">None</p>'}</div></section>
    <section class="pane"><div class="pane-h">albums <span class="n">${al.length}</span></div><div class="pane-b">${al.length ? `<div class="agrid">${al.map(albumTile).join('')}</div>` : '<p class="empty">None</p>'}</div></section>
    <section class="pane" style="--len-w:${lenW(sg)}">${songHead(`songs <span class="n">${sg.length}</span>`)}<div class="pane-b" data-list="search">${sg.map((s) => songRow(s, true)).join('') || '<p class="empty">None</p>'}</div></section></div>`;
    paintSel(v, 'search');
}
