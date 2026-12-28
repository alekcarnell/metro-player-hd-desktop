// The library as the views see it: artists, albums and songs built from the
// flat track list the main process sends, plus audiobooks, videos, pictures and podcasts.
import { hash, byName, rng, shuffle } from './util.js';
import { genArt } from './art.js';
import { store, persist } from './state.js';

export const M = {
    songs: [], artists: [], albums: [], genres: [], books: [], videos: [], pictureFolders: [], podcasts: [],
    byId: new Map(), lastScan: null, loaded: false, key: null,
};

const artUrl = (name) => (name ? `media://lib/art/${encodeURIComponent(name)}` : null);
const sortKey = (s) => s.replace(/^the\s+/i, '');

const DISC_DIR = /^(cd|dis[ck])\s*\d+\b/i;
const DISC_SUFFIX = /[\s:,-]*[([]?\b(cd|dis[ck])\s*\d+[)\]]?\s*$/i;
const lastSep = (dir) => Math.max(dir.lastIndexOf('/'), dir.lastIndexOf('\\'));

/**
 * A function that remembers what fn gave for each string, for the few per-folder and per-tag
 * workings below: buildLibrary asks them about every track, and most tracks share them.
 */
function memo(fn) {
    const seen = new Map();
    const f = (k) => { let v = seen.get(k); if (v === undefined && !seen.has(k)) { v = fn(k); seen.set(k, v); } return v; };
    f.clear = () => seen.clear();
    return f;
}

/** The folder an album lives in: a "CD 1" or "Disc 2 - Live" folder counts as the one above it. */
export function albumFolder(dir) {
    const cut = lastSep(dir);
    return cut > 0 && DISC_DIR.test(dir.slice(cut + 1)) ? dir.slice(0, cut) : dir;
}

/** 2 for a ".../CD 2 - Live" folder; null for any other. */
export function discFromFolder(dir) {
    const m = DISC_DIR.exec(dir.slice(lastSep(dir) + 1));
    return m ? Number(/\d+/.exec(m[0])[0]) : null;
}

/** "Amplified Disc 2" -> "Amplified" */
export const albumTitle = (tag) => tag.replace(DISC_SUFFIX, '').trim() || tag;

// Copies on a network share are the ones hidden: a local copy starts playing sooner.
const remote = (r) => Number(/[\\/]gvfs[\\/]|^\\\\/.test(r.dir || ''));
const sameLength = (a, b) => (a.duration && b.duration ? Math.abs(a.duration - b.duration) <= 2 : a.size === b.size);

/**
 * Every song once. A copy is the same album, disc, track number and title, within a couple of
 * seconds of the same length. Artist isn't compared: an untagged copy takes its artist from
 * whichever folder it's in.
 */
export function withoutCopies(tracks) {
    const seen = new Map(), keep = new Set();
    // Local copies first, each side in its own order (cheaper than sorting by remote()).
    const order = tracks.filter((r) => !remote(r)).concat(tracks.filter(remote));
    for (const r of order) {
        const key = `${r.album}|${r.discNo || 1}|${r.trackNo ?? ''}|${r.title}`.toLowerCase();
        const same = seen.get(key) || [];
        if (same.some((o) => sameLength(o, r))) continue;
        same.push(r);
        seen.set(key, same);
        keep.add(r);
    }
    return tracks.filter((r) => keep.has(r));
}

/**
 * Tracks grouped into albums by folder, so an album stays whole whatever its tags say: a split EP,
 * a "feat." album artist or a "Disc 2" album tag doesn't break it up. Songs loose at the top of a
 * collection folder (or sent without a folder) are grouped by album artist and album tag instead.
 *
 * Folders that hold one album between them are joined when they're side by side ("Record (Disc 1)"
 * and "Record") or one is inside the other ("Record/Bonus CD"), have the same album name and
 * artist, and their track numbers don't clash. A clash means two editions, which stay apart.
 */
export function groupAlbums(tracks, roots = []) {
    const top = new Set(roots);
    const groups = new Map();
    for (const r of tracks) {
        const dir = r.dir == null ? null : folderOf(r.dir);
        const key = dir == null || top.has(dir)
            ? `tags:${(r.albumArtist || r.artist || '').toLowerCase()}|${(r.album || '').toLowerCase()}`
            : `dir:${dir}`;
        if (!groups.has(key)) groups.set(key, { key, dir, tracks: [] });
        groups.get(key).tracks.push(r);
    }
    const joinable = [];
    for (const g of groups.values()) {
        const tags = g.tracks.map((r) => titleOf(r.album || 'Unknown Album'));
        // One album name between them: use it. Different names: the folder's own name says it best.
        const oneName = new Set(tags.map((t) => t.toLowerCase())).size === 1;
        g.title = oneName || !g.dir ? mostCommon(tags) : g.dir.slice(lastSep(g.dir) + 1);
        g.artist = mostCommon(g.tracks.map((r) => r.albumArtist || r.artist || 'Unknown Artist'));
        if (oneName && g.key.startsWith('dir:') && lastSep(g.dir) > 0) joinable.push(g);
    }
    // Outer folders first, so an album is there before the folders inside it. Each album is filed
    // under its own folder (for folders inside it) and its parent (for folders beside it).
    const filed = new Map();
    const at = (dir, g) => `${dir}|${g.artist}|${g.title}`.toLowerCase();
    for (const g of joinable.sort((a, b) => a.dir.length - b.dir.length)) {
        const parent = g.dir.slice(0, lastSep(g.dir));
        const into = filed.get(at(parent, g));
        g.slots = new Set(g.tracks.map(slot));
        if (into && !g.tracks.some((r) => into.slots.has(slot(r)))) {
            into.tracks.push(...g.tracks);
            g.slots.forEach((s) => into.slots.add(s));
            g.joined = true;
            if (!filed.has(at(g.dir, g))) filed.set(at(g.dir, g), into);
            continue;
        }
        if (!filed.has(at(g.dir, g))) filed.set(at(g.dir, g), g);
        if (!into) filed.set(at(parent, g), g);
    }
    return [...groups.values()].filter((g) => !g.joined);
}

// Remembered for one buildLibrary run (cleared at its start).
const folderOf = memo(albumFolder), folderDisc = memo(discFromFolder), titleOf = memo(albumTitle);
const discOf = (r) => r.discNo ?? (r.dir ? folderDisc(r.dir) : null);
const slot = (r) => `${discOf(r) || 1}|${r.trackNo ?? r.title}`;

/** The most common value, the first one seen on a tie. */
function mostCommon(values) {
    const counts = new Map();
    for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
    let best = values[0], n = 0;
    for (const [v, c] of counts) if (c > n) { best = v; n = c; }
    return best;
}

// The collection as the main process sent it (Library.forWindow): id -> [list, record], in the
// main process's order. Updates during a scan carry only what changed, applied here. A window
// that started from its kept collection (useKept) has no records until it asks for them.
const SENT_LISTS = ['tracks', 'books', 'videos', 'pictures', 'podcasts'];
const sent = new Map();
let sentMeta = { key: null, roots: [], lastScan: null, scanning: false };
let haveRecords = false;

/**
 * Takes in a whole collection or the changes since the last one. False when nothing in it
 * changed, and for { cached: true } (the kept collection is still right; see useKept).
 */
export function mergeLibrary(msg) {
    sentMeta = { key: msg.key ?? null, roots: msg.roots || [], lastScan: msg.lastScan ?? null, scanning: Boolean(msg.scanning) };
    M.lastScan = sentMeta.lastScan;
    if (msg.cached) { sent.clear(); haveRecords = false; return false; }
    if (!msg.delta) { sent.clear(); haveRecords = true; }
    let n = 0;
    for (const id of msg.removed || []) n += Number(sent.delete(id));
    for (const k of SENT_LISTS) for (const r of msg[k] || []) { sent.set(r.id, [k, r]); n++; }
    return !msg.delta || n > 0;
}

/** False after starting from the kept collection, until the whole collection has been sent. */
export const hasRecords = () => haveRecords;

/** Everything taken in by mergeLibrary, as one snapshot for buildLibrary. */
export function sentSnapshot() {
    const snap = { tracks: [], books: [], videos: [], pictures: [], podcasts: [], ...sentMeta };
    for (const [k, r] of sent.values()) snap[k].push(r);
    return snap;
}

/** What libcache.js keeps of the built collection: everything buildLibrary makes. */
export function keptLibrary() {
    const { key, songs, artists, albums, genres, books, videos, pictureFolders } = M;
    return { key, songs, artists, albums, genres, books, videos, pictureFolders, localPods };
}

/** Starts from a kept collection (see keptLibrary) instead of building one. */
export function useKept(k) {
    Object.assign(M, { key: k.key, songs: k.songs, artists: k.artists, albums: k.albums, genres: k.genres, books: k.books, videos: k.videos, pictureFolders: k.pictureFolders });
    localPods = k.localPods || [];
    // Played marks on the podcasts library's files are kept in the state, which may be newer.
    for (const p of localPods) for (const e of p.eps) e.played = Boolean(store.localPlayed?.[e.id]);
    M.loaded = true;
    joinPodcasts();
}

const artistId = (name) => 'ar' + hash(name.toLowerCase()).toString(36);
const albumId = (artist, title) => 'al' + hash(`${artist.toLowerCase()}|${title.toLowerCase()}`).toString(36);
const trackOrder = (a, b) => (a.disc || 1) - (b.disc || 1) || (a.n ?? 999) - (b.n ?? 999) || byName(a.title, b.title);
const albumOrder = (a, b) => (a.year || 0) - (b.year || 0) || byName(a.title, b.title);
const artistOrder = (a, b) => byName(sortKey(a.name), sortKey(b.name));

/** The genre of songs whose tags don't name one. */
export const NO_GENRE = 'Unknown Genre';

/** The genres a tag names, spelled as written: "Rock / Pop" is Rock and Pop. The Android app splits the same way (genreNames in Library.kt). */
export function genreNames(tag) {
    const out = new Map();
    for (const part of String(tag || '').split(/[/|,;\\]/)) {
        const name = part.trim(), key = name.toLowerCase();
        if (name && !out.has(key)) out.set(key, name);
    }
    return [...out.values()];
}

export function buildLibrary(snap) {
    folderOf.clear(); folderDisc.clear(); titleOf.clear();
    const artists = new Map(), albums = new Map(), genres = new Map(), songs = [];
    const artistFor = (arName) => {
        const arKey = arName.toLowerCase();
        let ar = artists.get(arKey);
        if (!ar) {
            ar = { kind: 'artist', id: artistId(arName), name: arName, albums: [], genres: new Map(), genre: '', songCount: 0 };
            artists.set(arKey, ar);
        }
        return ar;
    };
    const ids = new Set();
    for (const group of groupAlbums(withoutCopies(snap.tracks), snap.roots)) {
        const { title } = group;
        const ar = artistFor(group.artist);
        // The same id as before albums followed folders (artist + album name), so pins and
        // history still find it; a second album with that artist and name gets one from its folder.
        let id = albumId(ar.name, title);
        if (ids.has(id)) id = 'al' + hash(group.key).toString(36);
        ids.add(id);
        const al = { kind: 'album', id, title, artist: ar, year: null, songs: [], added: Infinity, artName: null };
        albums.set(group.key, al);
        ar.albums.push(al);
        for (const r of group.tracks) addSong(r, al);
    }
    function addSong(r, al) {
        const ar = artistFor(r.albumArtist || r.artist || 'Unknown Artist');
        // A split EP or a guest's album shows under each artist on it.
        if (!ar.albums.includes(al)) ar.albums.push(al);
        const s = {
            kind: 'song', id: r.id, title: r.title, n: r.trackNo, disc: discOf(r), len: r.duration || 0,
            year: r.year, genre: r.genre, added: r.added, album: al, artist: ar,
            who: r.artist, from: al.title, src: `media://lib/track/${r.id}`, genres: [],
        };
        al.songs.push(s); songs.push(s); ar.songCount++;
        // In every genre its tag names, or with the other songs that have none.
        const named = genreNames(r.genre);
        for (const name of named.length ? named : [NO_GENRE]) {
            const key = name.toLowerCase();
            let g = genres.get(key);
            if (!g) { g = { kind: 'genre', id: 'gn' + hash(key).toString(36), names: [], songs: [], albums: new Set() }; genres.set(key, g); }
            g.names.push(name); g.songs.push(s); g.albums.add(al); s.genres.push(g);
        }
        if (r.year && (!al.year || r.year > al.year)) al.year = r.year;
        if (r.added < al.added) al.added = r.added;
        if (!al.artName && r.art) al.artName = r.art;
        if (r.genre) { const g = r.genre.toLowerCase(); ar.genres.set(g, (ar.genres.get(g) || 0) + 1); }
    }
    for (const al of albums.values()) {
        al.art = artUrl(al.artName);
        al.songs.sort(trackOrder);
        al.dur = al.songs.reduce((t, s) => t + s.len, 0);
    }
    for (const ar of artists.values()) {
        ar.genre = [...ar.genres.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
        ar.albums.sort(albumOrder);
    }
    M.artists = [...artists.values()].sort(artistOrder);
    M.albums = [...albums.values()];
    for (const g of genres.values()) {
        g.name = mostCommon(g.names);
        delete g.names;
        g.albums = [...g.albums];
    }
    M.genres = [...genres.values()].sort((a, b) => (a.name === NO_GENRE) - (b.name === NO_GENRE) || byName(a.name, b.name));
    M.songs = songs;
    M.books = buildBooks(snap.books || []);
    localPods = buildLocalPodcasts(snap.podcasts || []);
    joinPodcasts();
    M.videos = snap.videos.map((v) => ({
        kind: 'video', id: v.id, title: v.title, who: v.folder, from: v.folder, folder: v.folder,
        len: v.duration || 0, thumb: v.thumb, added: v.added, src: `media://lib/video/${v.id}`,
    })).sort((a, b) => byName(a.title, b.title));
    const folders = new Map();
    for (const p of snap.pictures) {
        if (!folders.has(p.folder)) folders.set(p.folder, { kind: 'pfolder', id: 'pf' + hash(p.folder).toString(36), title: p.folder, pics: [] });
        folders.get(p.folder).pics.push({ kind: 'picture', id: p.id, name: p.name, thumb: `media://lib/thumb/${p.id}`, src: `media://lib/picture/${p.id}` });
    }
    M.pictureFolders = [...folders.values()].sort((a, b) => byName(a.title, b.title));
    M.pictureFolders.forEach((f) => f.pics.sort((a, b) => byName(a.name, b.name)));
    M.lastScan = snap.lastScan;
    M.key = snap.key ?? null; // the main process's key for these records (see libcache.js)
    M.loaded = true;
    reindex();
}

// ─── audiobooks ─────────────────────────────────────────────────────────────
// One folder is one book ("CD 2" folders join the one above), its files the book's parts in
// disc, track and file-name order. Files loose in an audiobook folder itself (root) are grouped
// by album tag, so a folder of .m4b files is a shelf of books.

const fileOrder = byName;
const known = (s, unknown) => (s && s !== unknown ? s : '');
const folderName = (dir) => dir.slice(lastSep(dir) + 1);

/** A book's id from its folder, and from its album tag when it shares the folder with other books. */
export const bookId = (key) => 'bk' + hash(key.toLowerCase()).toString(36);

export function buildBooks(recs) {
    const groups = new Map();
    for (const r of recs) {
        const dir = folderOf(r.dir);
        const key = r.root ? `${dir}|${known(r.album, 'Unknown Album') || r.file}` : dir;
        let g = groups.get(key);
        if (!g) groups.set(key, (g = { key, dir, root: r.root, recs: [] }));
        g.recs.push(r);
    }
    const books = [];
    for (const g of groups.values()) {
        g.recs.sort((a, b) => (discOf(a) || 1) - (discOf(b) || 1) || (a.trackNo ?? 1e4) - (b.trackNo ?? 1e4) || fileOrder(a.file, b.file));
        const first = g.recs[0];
        const tag = known(first.album, 'Unknown Album');
        const title = (g.root ? tag || first.title : tag) || folderName(g.dir);
        const author = known(first.albumArtist, 'Unknown Artist') || known(first.artist, 'Unknown Artist');
        const b = {
            kind: 'book', id: bookId(g.key), title, author, folder: g.dir, parts: [], chapters: [], len: 0,
            added: Math.min(...g.recs.map((r) => r.added || 0)), artName: g.recs.find((r) => r.art)?.art || null,
        };
        b.art = artUrl(b.artName);
        let at = 0;
        for (const r of g.recs) {
            const part = {
                kind: 'part', id: r.id, title: r.title, len: r.duration || 0, book: b, at,
                who: author, from: title, src: `media://lib/book/${r.id}`, chs: r.chapters || [],
            };
            b.parts.push(part);
            // A part with chapters of its own (an .m4b) shows them; otherwise the part is a chapter.
            if (part.chs.length) part.chs.forEach((c, i) => b.chapters.push({ title: c.t || `chapter ${b.chapters.length + 1}`, part, start: c.s, i }));
            else b.chapters.push({ title: r.title, part, start: 0, i: 0 });
            at += part.len;
        }
        b.len = at;
        books.push(b);
    }
    return books.sort((a, b) => byName(sortKey(a.title), sortKey(b.title)));
}

/** The chapter of [part] playing at [pos] seconds: the last one starting at or before it. */
export function chapterAt(part, pos) {
    if (!part?.chs?.length) return null;
    let i = 0;
    while (i + 1 < part.chs.length && part.chs[i + 1].s <= pos + 0.25) i++;
    return i;
}

/** Where a book is up to: the saved part and second, or the start. Finished books start over. */
export function bookPlace(b) {
    const saved = store.books?.[b.id];
    const i = saved && !saved.done ? b.parts.findIndex((p) => p.id === saved.p) : -1;
    return i < 0 ? { i: 0, t: 0 } : { i, t: saved.t || 0 };
}

/** Seconds left in a book, or null before it's been started. */
export function bookLeft(b) {
    const saved = store.books?.[b.id];
    if (!saved || saved.done) return null;
    const { i, t } = bookPlace(b);
    return Math.max(0, b.len - (b.parts[i].at + t));
}

let feedPods = [], localPods = [];

/**
 * Audio files in the podcasts library's folders: each folder is a series, newest file first.
 * Played marks are kept in store.localPlayed (feeds keep theirs in the main process).
 */
export function buildLocalPodcasts(recs) {
    const series = new Map();
    for (const r of recs) {
        let p = series.get(r.dir);
        if (!p) {
            const title = r.dir.split(/[\\/]/).filter(Boolean).pop() || 'Podcasts';
            p = { kind: 'podcast', local: true, id: `localpod:${r.dir}`, title, by: '', desc: '', art: null, eps: [] };
            series.set(r.dir, p);
        }
        if (!p.by && r.artist && r.artist !== 'Unknown Artist') p.by = r.artist;
        if (!p.art && r.art) p.art = artUrl(r.art);
        p.eps.push({
            kind: 'episode', local: true, id: r.id, title: r.title, len: r.duration || 0, date: r.added || null,
            played: Boolean(store.localPlayed?.[r.id]), summary: '', who: p.title, from: p.title, pod: p, src: `media://lib/track/${r.id}`,
        });
    }
    for (const p of series.values()) {
        p.eps.sort((a, b) => (b.date || 0) - (a.date || 0) || byName(b.title, a.title));
        for (const e of p.eps) e.from = e.who = p.by || p.title;
    }
    return [...series.values()];
}

/** A subscription's downloaded episodes are files in the podcasts library too: they're shown with the subscription only. */
function withoutDownloads(p, mine) {
    const eps = p.eps.filter((e) => !mine.has(e.id));
    if (eps.length === p.eps.length) return p;
    const rest = { ...p, eps };
    for (const e of eps) e.pod = rest;
    return rest;
}

function joinPodcasts() {
    const mine = new Set(feedPods.flatMap((p) => p.eps.map((e) => e.file)).filter(Boolean));
    const local = mine.size ? localPods.map((p) => withoutDownloads(p, mine)).filter((p) => p.eps.length) : localPods;
    M.podcasts = [...feedPods, ...local].sort((a, b) => byName(a.title, b.title));
    reindex();
}

/** An episode's file in the collection, which is what goes on a device; null when it hasn't been downloaded. */
export const episodeFile = (e) => (e.local ? e.id : e.file);

/** Marks an episode played or not, wherever its mark is kept. */
export function markPlayed(e, on) {
    e.played = on;
    if (!e.local) return window.metro.setPlayed(e.id, on);
    if (!store.localPlayed || typeof store.localPlayed !== 'object') store.localPlayed = {};
    if (on) store.localPlayed[e.id] = true; else delete store.localPlayed[e.id];
    persist('localPlayed');
    return null;
}

export function buildPodcasts(list) {
    feedPods = list.map((f) => {
        const p = { kind: 'podcast', id: f.id, title: f.title, by: f.author, desc: f.description, art: artUrl(f.art), url: f.url, eps: [] };
        p.eps = f.episodes.map((e) => ({
            kind: 'episode', id: e.id, title: e.title, len: e.duration || 0, date: e.date, played: e.played,
            summary: e.summary, who: f.title, from: f.author || f.title, pod: p, file: e.file || null, video: /^video\//i.test(e.type || ''),
            // The file's id is in the address, so one that's already streaming carries on as it was.
            src: `media://lib/episode/${f.id}/${e.id}${e.file ? `/${e.file}` : ''}`,
        }));
        return p;
    });
    joinPodcasts();
}

function reindex() {
    const m = new Map();
    for (const list of [M.songs, M.albums, M.artists, M.genres, M.videos, M.books]) for (const x of list) m.set(x.id, x);
    for (const b of M.books) for (const p of b.parts) m.set(p.id, p);
    for (const f of M.pictureFolders) { m.set(f.id, f); for (const p of f.pics) m.set(p.id, p); }
    for (const p of M.podcasts) { m.set(p.id, p); for (const e of p.eps) { m.set(e.id, e); if (e.file) m.set(e.file, e); } }
    M.byId = m;
}

/**
 * The artists, albums and songs on a device, shaped like the collection's (with the same ids) but
 * holding only what's there. songs: the collection's songs on it.
 */
export function deviceLibrary(songs) {
    const artists = new Map(), albums = new Map();
    const artistFor = ({ id, name }) => {
        if (!artists.has(id)) artists.set(id, { kind: 'artist', id, name, albums: [] });
        return artists.get(id);
    };
    for (const s of songs) {
        const { id, title, year, added, art } = s.album;
        let al = albums.get(id);
        if (!al) {
            al = { kind: 'album', id, title, artist: artistFor(s.album.artist), year, added, art, songs: [] };
            albums.set(id, al);
            al.artist.albums.push(al);
        }
        al.songs.push(s);
        const ar = artistFor(s.artist);
        if (!ar.albums.includes(al)) ar.albums.push(al);
    }
    for (const al of albums.values()) al.songs.sort(trackOrder);
    for (const ar of artists.values()) ar.albums.sort(albumOrder);
    const lib = { artists: [...artists.values()].sort(artistOrder), albums: [...albums.values()], songs, byId: new Map() };
    for (const list of [lib.artists, lib.albums, lib.songs]) for (const x of list) lib.byId.set(x.id, x);
    return lib;
}

export const get = (id) => M.byId.get(id);

/** The real cover URL, or null when the item has none. */
export function realArt(it) {
    if (!it) return null;
    switch (it.kind) {
    case 'song': return it.album.art;
    case 'album': return it.art;
    case 'artist': return it.albums.find((a) => a.art)?.art || null;
    case 'genre': return it.albums.find((a) => a.art)?.art || null;
    case 'video': return it.thumb && it.thumb !== 'none' ? artUrl(it.thumb) : null;
    case 'episode': return it.pod.art;
    case 'podcast': return it.art;
    case 'book': return it.art;
    case 'part': return it.book.art;
    default: return null;
    }
}

/** A cover URL for anything: the real art, or a generated one. */
export function artFor(it) {
    if (!it) return '';
    const real = realArt(it);
    if (real) return real;
    switch (it.kind) {
    case 'song': return artFor(it.album);
    case 'album': return (it.gen ??= genArt(`${it.title}|${it.artist.name}`));
    case 'artist': return artFor(it.albums[it.albums.length - 1]);
    case 'genre': return artFor(it.albums[0]);
    case 'video': return (it.gen ??= genArt(it.title, 320, 180));
    case 'episode': return artFor(it.pod);
    case 'podcast': return (it.gen ??= genArt(it.title));
    case 'book': return (it.gen ??= genArt(`${it.title}|${it.author}`));
    case 'part': return artFor(it.book);
    default: return '';
    }
}

/** Everything a reference like "album:al123" stands for, in play order. */
export function itemsOf(ref) {
    const i = ref.indexOf(':');
    const kind = ref.slice(0, i);
    if (kind === 'playlist') return playlistSongs(ref.slice(i + 1));
    if (kind === 'songs') return ref.slice(i + 1).split(',').map(get).filter(Boolean); // several selected songs
    const o = get(ref.slice(i + 1));
    if (!o) return [];
    if (kind === 'song' || kind === 'video' || kind === 'episode' || kind === 'part' || kind === 'picture') return [o];
    if (kind === 'pfolder') return o.pics.slice();
    if (kind === 'book') return o.parts.slice();
    if (kind === 'album') return o.songs.slice();
    if (kind === 'genre') return o.songs.slice();
    if (kind === 'artist' || kind === 'dj') return o.albums.flatMap((a) => a.songs);
    if (kind === 'podcast') return o.eps.slice();
    return [];
}

// ─── playlists ──────────────────────────────────────────────────────────────
// Kept in store.playlists as { id, name, ids: [song ids] }. Songs that have
// left the collection stay in the list and are skipped until they return.

// Favorites is built in: every song with a heart ("I like it"), in the order they got it. It isn't
// in store.playlists, so it can't be renamed, deleted, rearranged or added to, and it never syncs:
// the phone keeps its own favorites.
export const FAVORITES = 'favorites';

export const favoritesPlaylist = () => ({
    id: FAVORITES, name: 'favorites', fixed: true, modified: 0,
    ids: Object.keys(store.ratings).filter((id) => store.ratings[id] > 0),
});

export const findPlaylist = (id) => (id === FAVORITES ? favoritesPlaylist() : store.playlists.find((p) => p.id === id) || null);

/** A playlist's songs that are in the collection now, in playlist order. */
export function playlistSongs(id) {
    const p = findPlaylist(id);
    return p ? p.ids.map(get).filter((s) => s?.kind === 'song') : [];
}

// ─── related artists ────────────────────────────────────────────────────────
// Genre tags in the wild: "Alt. Rock", "kpop", "Post-Rock", "Hip-Hop/Rap",
// "Heavy Metal | Power Metal | Folk Metal". Each is split into genres and spelled one way.
const GENRE_ALIAS = {
    alt: 'alternative', 'alt rock': 'alternative rock', 'alternative/rock': 'alternative rock',
    kpop: 'k pop', jpop: 'j pop', 'r and b': 'rnb', 'r n b': 'rnb', rb: 'rnb', 'rhythm and blues': 'rnb',
    hiphop: 'hip hop', rap: 'hip hop', 'hip hop rap': 'hip hop', electronica: 'electronic', electro: 'electronic',
    dnb: 'drum and bass', 'drum n bass': 'drum and bass', drumnbass: 'drum and bass', 'drum bass': 'drum and bass',
};
// Tags that say nothing about how an artist sounds.
const NOT_A_GENRE = new Set(['other', 'others', 'unknown', 'unknown genre', 'misc', 'miscellaneous', 'genre', 'none', 'various', 'default']);
// Words that modify a genre rather than name one: "post-rock" and "post-hardcore" share no sound.
const MODIFIERS = new Set([
    'and', 'n', 'the', 'music', 'post', 'neo', 'nu', 'new', 'atmospheric', 'progressive', 'experimental',
    'melodic', 'symphonic', 'classic', 'modern', 'hard', 'heavy', 'soft', 'true', 'epic', 'dark', 'k', 'j', 'uk', 'us',
]);

/** One raw tag as the genres it names, each spelled one way. */
export function genresOf(tag) {
    const out = [];
    for (const part of String(tag || '').toLowerCase().split(/\s*[/|,;]\s*/)) {
        let g = part.replace(/['’.]/g, '').replace(/[&+]/g, ' and ').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
        g = GENRE_ALIAS[g] || g;
        if (g && !NOT_A_GENRE.has(g) && !/^\(?\d+\)?$/.test(g)) out.push(g);
    }
    return [...new Set(out)];
}

/** A map scaled to length 1, so the dot product of two is their cosine similarity. */
function unit(m) {
    let len = 0;
    for (const v of m.values()) len += v * v;
    len = Math.sqrt(len);
    if (len) for (const [k, v] of m) m.set(k, v / len);
    return m;
}
const dot = (a, b) => { let s = 0; for (const [k, v] of a) { const w = b.get(k); if (w) s += v * w; } return s; };

// An artist's sound, from every song's genre tag: the genres themselves, and the
// genre words without modifiers ("black metal" and "power metal" both say "metal").
const profiles = new WeakMap();
function profile(ar) {
    let p = profiles.get(ar);
    if (p) return p;
    const genres = new Map(), words = new Map();
    for (const [tag, count] of ar.genres) {
        const gs = genresOf(tag);
        for (const g of gs) {
            genres.set(g, (genres.get(g) || 0) + count / gs.length);
            const ws = g.split(' ').filter((w) => !MODIFIERS.has(w));
            for (const w of ws.length ? ws : [g]) words.set(w, (words.get(w) || 0) + count / gs.length / (ws.length || 1));
        }
    }
    p = { genres: unit(genres), words: unit(words) };
    profiles.set(ar, p);
    return p;
}

/** Artists that sound alike: shared genres count most, then shared genre words, then
 *  albums they share (a split EP, a guest spot). Artists with nothing in common are left
 *  out, so fewer than n can come back. Equally close artists come in an order of their
 *  own for each artist, so one big artist doesn't turn up as everyone's match. */
export function related(ar, n = 7) {
    return relatedScored(ar, n).map((x) => x.artist);
}

/** related(), with each artist's closeness score. */
function relatedScored(ar, n) {
    const mine = profile(ar), myAlbums = new Set(ar.albums);
    const out = [];
    for (const a of M.artists) {
        if (a === ar) continue;
        const p = profile(a);
        const shared = a.albums.reduce((k, al) => k + myAlbums.has(al), 0);
        const score = 3 * dot(mine.genres, p.genres) + dot(mine.words, p.words) + 1.5 * Math.min(shared, 2);
        if (score >= 0.35) out.push({ artist: a, score: Math.round(score * 100), tie: hash(ar.id + a.id) });
    }
    return out.sort((x, y) => y.score - x.score || x.tie - y.tie).slice(0, n);
}

/** Whether a song's own genre tag fits an artist's sound. An untagged song fits, and so
 *  does any song for an artist with no tags. */
function songFits(s, sound) {
    const gs = genresOf(s.genre);
    if (!gs.length || !sound.genres.size) return true;
    return gs.some((g) => sound.genres.has(g) || g.split(' ').some((w) => !MODIFIERS.has(w) && sound.words.has(w)));
}

/**
 * A Smart DJ mix for an artist: about a third their own songs, the rest from related
 * artists. Only artists at least half as close as the closest one are used, closer ones
 * get more songs, no one artist's big catalogue crowds out the rest, and a related artist's
 * songs tagged with a genre that doesn't fit (a side project, an odd album) are skipped.
 * ok(song) filters out songs, such as ones rated "I don't like it".
 */
export function djMix(ar, { withRelated = true, size = 40, ok = () => true, seed = Date.now() } = {}) {
    const r = rng(seed);
    const own = shuffle(ar.albums.flatMap((a) => a.songs).filter((s) => s.artist === ar && ok(s)), seed);
    if (!withRelated) return own.slice(0, size);
    const sound = profile(ar);
    const close = relatedScored(ar, 12);
    const best = close[0]?.score || 0;
    const seen = new Set(own);
    const groups = close.filter((x) => x.score * 2 >= best).map((x, i) => ({
        weight: x.score,
        songs: shuffle(x.artist.albums.flatMap((a) => a.songs).filter((s) => s.artist === x.artist && !seen.has(s) && ok(s) && songFits(s, sound)), seed + i + 1),
    })).filter((g) => g.songs.length);

    // Related songs: each pick goes to an artist at random, weighted by closeness.
    const rel = [];
    const want = size - Math.min(own.length, Math.ceil(size / 3));
    while (rel.length < want && groups.length) {
        let x = r() * groups.reduce((t, g) => t + g.weight, 0), i = 0;
        while (i < groups.length - 1 && (x -= groups[i].weight) > 0) i++;
        rel.push(groups[i].songs.pop());
        if (!groups[i].songs.length) groups.splice(i, 1);
    }
    // Own songs fill the rest, so an artist with few related ones still gets a full mix.
    const mix = [...own.slice(0, size - rel.length), ...rel];
    return spreadArtists(mix, r);
}

/** Puts a mix in a random order where the same artist never plays twice in a row, if that can
 *  be done: each next song comes from a random artist other than the last one, weighted by
 *  how many songs they have left, and an artist with more than half the rest goes next. */
function spreadArtists(list, r) {
    const left = new Map();
    for (const s of list) { if (!left.has(s.artist)) left.set(s.artist, []); left.get(s.artist).push(s); }
    const out = [];
    let last = null, total = list.length;
    while (total) {
        const can = [...left].filter(([a, l]) => l.length && (a !== last || left.size === 1));
        const pool = can.length ? can : [...left].filter(([, l]) => l.length);
        const crowd = pool.find(([, l]) => l.length > total / 2 && l.length > 1);
        let pick = crowd;
        if (!pick) {
            let x = r() * pool.reduce((t, [, l]) => t + l.length, 0), i = 0;
            while (i < pool.length - 1 && (x -= pool[i][1].length) > 0) i++;
            pick = pool[i];
        }
        out.push(pick[1].pop());
        last = pick[0];
        if (!pick[1].length) left.delete(last);
        total--;
    }
    return out;
}
