'use strict';
// The media library: walks the monitored folders, reads tags, caches album
// art and keeps an index in <userData>/library.json. Only changed files are
// re-read on a rescan (same path, mtime and size means unchanged).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');
const { mediaKind, idFor, isBookFile, isBookDir, isBookTagged, BOOK_DIR_RE } = require('./paths');
const Libraries = require('./libraries');
const { JsonStore } = require('./store');

const COVER_RE = /^(cover|folder|front|album|albumart[^.]*)\.(jpe?g|png|webp)$/i;
// Any image beside the songs can be the album's art; see coverRank for which one wins.
const ART_FILE_RE = /\.(jpe?g|png|webp|gif)$/i;
// Subfolders that rip and download tools keep the scans in.
const ART_SUBDIR_RE = /^(scans?|artwork|art|covers?|images?|pics|pictures|booklet)$/i;
// "CD 1", "Disc 2", "Bonus DVD": a part of an album, whose art is usually in the folder above.
const DISC_DIR_RE = /^(cd|dis[ck]|dvd|bonus|extras?|side)\b|\b(cd|dis[ck])\s*\d+\b|\bbonus\b/i;
// Scans that are never the front cover.
const NOT_FRONT_RE = /\b(back|rear|tray|inlay|inside|inner|spine|matrix)\b/i;
// Bump when the art lookup learns new places to look: songs left without art are checked again.
const ART_LOOKUP = 3;
const ART_TAG_LOOKS = 30; // songs read for an embedded picture per folder by the art check
const ART_CHECK_DELAY_MS = 20 * 1000; // the art check starts this long after opening
const IMG_EXT = { 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const MAX_ART_BYTES = 8 * 1024 * 1024;
const MAX_THUMB_SOURCE_BYTES = 64 * 1024 * 1024;
// Pictures are decoded for thumbnails in the main process at 4 bytes a pixel. A small file can claim to be
// enormous, so past this many pixels the window (which is sandboxed) is given the original instead.
const MAX_DECODE_PIXELS = 120e6;
// Album art in grids and lists is drawn at most about 160 px wide, so a 320 px copy is sharp on a
// HiDPI screen and far quicker to decode than a 3000 px scan. Art this small is served as it is.
const ART_THUMB_PX = 320;
const SMALL_ART_BYTES = 48 * 1024;
const NETWORK_CHECK_MS = 24 * 60 * 60 * 1000; // network folders are checked at most this often on opening
const NETWORK_CHECK_DELAY_MS = 60 * 1000; // and this long after opening, once the app has settled
const GENTLE_WALK_PARALLEL = 2;
// inotify watches are a shared, per-user kernel resource (8192 by default on
// some systems), so only this many folders are watched in total.
const MAX_WATCHED_DIRS = 5000;
// statfs magic numbers for network filesystems (CIFS, SMB2, SMB, NFS, AFS,
// Ceph, 9P). inotify doesn't see changes made on the server, so watching them
// costs a lot and catches almost nothing.
const NETWORK_FS = new Set([0xFF534D42, 0xFE534D42, 0x517B, 0x6969, 0x5346414F, 0x00C36400, 0x01021997]);
const INDEX_VERSION = 3;
const WALK_PARALLEL = 16; // folder and file requests in flight at once while walking
const READ_PARALLEL = 4; // files having their tags read at once
const PUBLISH_MS = 3000; // how often a running scan shows what it has read so far
const PUBLISH_MAX_MS = 15000; // ...and the longest it waits, for a very large collection (see publishEvery)
const SAVE_EVERY_MS = 30000; // save the index this often during a long tag read, in case the app is killed
const LEADING_NUMBER = /^(?:\d{1,2}[-.])?(\d{1,3})(?:\s*[-._)]\s*|\s+)/;

/**
 * Some tag editors put a stray byte or two in front of an embedded picture, and then nothing can
 * decode it. Drops anything before a PNG or JPEG header in the first few bytes.
 */
function trimToImage(buf) {
    for (let i = 1; i < Math.min(16, buf.length - 3); i++) {
        if ((buf[i] === 0x89 && buf[i + 1] === 0x50 && buf[i + 2] === 0x4e && buf[i + 3] === 0x47)
            || (buf[i] === 0xff && buf[i + 1] === 0xd8 && buf[i + 2] === 0xff)) {
            return buf[0] === 0x89 || buf[0] === 0xff ? buf : buf.subarray(i);
        }
    }
    return buf;
}

/** The number of pixels a PNG or JPEG says it has, from its header; 0 for anything else. */
function pixelCount(buf) {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return buf.readUInt32BE(16) * buf.readUInt32BE(20);
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return 0;
    for (let i = 2; i + 9 < buf.length;) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker === 0xff) { i++; continue; } // padding
        // The frame header; C4, C8 and CC are other things.
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return buf.readUInt16BE(i + 5) * buf.readUInt16BE(i + 7);
        i += marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8) ? 2 : 2 + buf.readUInt16BE(i + 2);
    }
    return 0;
}

const clean = (s) => (typeof s === 'string' ? s.replace(/\u0000/g, '').trim() : '');

/** The front cover among a file's embedded pictures, or the first one. */
function frontCover(pics) {
    if (!pics?.length) return null;
    return pics.find((p) => /front/i.test(p.type || '')) || pics.find((p) => !/back/i.test(p.type || '')) || pics[0];
}

const plain = (s) => s.toLowerCase().replace(/%20|[_+]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * How likely an image file in an album folder is its front cover: 0 is best, null is never
 * (a back or tray scan). folder: the album folder's name, which a cover is often named after.
 */
function coverRank(name, folder = '') {
    if (!ART_FILE_RE.test(name)) return null;
    const base = plain(path.parse(name).name);
    if (NOT_FRONT_RE.test(base)) return null;
    if (/^(cover|folder|front)$/.test(base)) return 0;
    if (/\bfront\b/.test(base)) return 1;
    if (/\b(cover|folder)\b/.test(base)) return 2;
    if (/^albumart.*large/.test(base)) return 3;
    if (base.length > 2 && plain(folder).includes(base)) return 4;
    if (/^albumart/.test(base)) return 6; // AlbumArtSmall, AlbumArt_{GUID}_Small
    if (/\b(cd|dis[ck]|booklet|label|sticker)\b/.test(base)) return 7;
    return 5;
}

/** The likeliest cover among a folder's file names, or null. */
function pickCover(names, folder) {
    let best = null, bestRank = Infinity;
    for (const n of names) {
        const r = coverRank(n, folder);
        if (r === null) continue;
        if (r < bestRank || (r === bestRank && (n.length < best.length || (n.length === best.length && n < best)))) {
            best = n; bestRank = r;
        }
    }
    return best;
}

/** "03 - Night Bus Home.mp3" -> "Night Bus Home" */
function titleFromFile(file) {
    const base = path.basename(file, path.extname(file));
    const t = base.replace(LEADING_NUMBER, '').replace(/_/g, ' ').trim();
    return t || base;
}

/** "03 - Night Bus Home.mp3" -> 3, "1-07 Song.flac" -> 7 */
function trackNoFromFile(file) {
    const m = LEADING_NUMBER.exec(path.basename(file));
    return m ? Number(m[1]) : null;
}

/** Artist and album guessed from a root/…/Artist/Album/track layout. */
function folderTags(file, root) {
    const rel = path.relative(root, path.dirname(file));
    const parts = rel && !rel.startsWith('..') ? rel.split(path.sep).filter(Boolean) : [];
    return {
        artist: parts.length >= 2 ? parts[parts.length - 2] : null,
        album: parts.length >= 1 ? parts[parts.length - 1] : null,
    };
}

/** "Camera / 2026" for root/Camera/2026/img.jpg; the root's own name for files at the top. */
function folderLabel(file, root) {
    const rel = path.relative(root, path.dirname(file));
    return rel && !rel.startsWith('..') ? rel.split(path.sep).join(' / ') : path.basename(root);
}

// music-metadata 13 renamed several common fields (albumArtist, trackNumber,
// discNumber, genres); the older names are still read so either version works.
function trackRecord({ file, root, stat, common = {}, format = {}, added, art }) {
    const ft = folderTags(file, root);
    const albumArtist = clean(common.albumArtist) || clean(common.albumartist);
    const artist = clean(common.artist) || albumArtist || ft.artist || 'Unknown Artist';
    const genres = common.genres ?? common.genre;
    const genre = Array.isArray(genres) ? genres[0] : genres;
    return {
        id: idFor(file),
        kind: 'track',
        title: clean(common.title) || titleFromFile(file),
        artist,
        albumArtist: albumArtist || artist,
        album: clean(common.album) || ft.album || 'Unknown Album',
        year: Number(common.year) || null,
        trackNo: common.trackNumber ?? common.track?.no ?? trackNoFromFile(file),
        discNo: common.discNumber ?? common.disk?.no ?? null,
        genre: clean(genre),
        duration: Number.isFinite(format.duration) ? Math.round(format.duration) : null,
        file: path.basename(file),
        mtime: stat.mtimeMs,
        size: stat.size,
        added,
        art: art || null,
    };
}

/**
 * Chapters as [{ t: title, s: start in seconds }], from music-metadata's list (MP4 chapter
 * tracks and Nero lists, ID3v2 CHAP frames). Empty unless there are at least two.
 */
function chapterList(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const c of list) {
        const s = Number(c?.start) / (Number(c?.timeScale) || 1);
        if (!Number.isFinite(s) || s < 0) continue;
        out.push({ t: clean(c.title).slice(0, 200), s: Math.round(s * 10) / 10 });
    }
    out.sort((a, b) => a.s - b.s);
    return out.length >= 2 ? out.slice(0, 2000) : [];
}

/** True for folders on a network share (Linux only; elsewhere the OS watcher copes). */
async function isNetworkFolder(dir) {
    if (process.platform !== 'linux') return false;
    if (/^\/run\/user\/\d+\/gvfs\//.test(dir)) return true; // GNOME's smb://, sftp:// mounts
    try { return NETWORK_FS.has((await fsp.statfs(dir)).type >>> 0); } catch { return false; }
}

/**
 * Collects media files into ctx.found and every readable folder into ctx.dirs, and records
 * each folder's listing in ctx.next ({ dir: { mtime, subdirs, files } }). Folders listed before
 * that have changed since go in ctx.changed.
 *
 * A quick walk (ctx.quick) trusts ctx.cache for any folder whose modified time hasn't changed:
 * adding, removing or renaming a file changes it, so the saved listing is still right, and the
 * files' size and date come from ctx.items instead of a stat each. That turns one request per
 * file into one per folder, which is what makes reopening the app on a network share fast.
 * Editing a file in place doesn't touch the folder's time, so a full walk is still needed now
 * and then to catch retagged files.
 *
 * Folders are read in parallel through ctx.io, a limiter: on a network share each request
 * waits on a round trip, so several in flight at once is much faster than one at a time.
 */
async function walk(root, dir, ctx, depth = 0) {
    if (depth > 12) return;
    let st;
    try { st = await ctx.io(() => fsp.stat(dir)); } catch (err) { unreachable(ctx, dir, root, err); return; }
    ctx.dirs.push(dir);
    const cached = ctx.cache?.[dir];
    let listing;
    if (ctx.quick && cached && cached.mtime === st.mtimeMs && !ctx.dirty?.has(dir)) {
        listing = cached;
    } else {
        let entries;
        try { entries = await ctx.io(() => fsp.readdir(dir, { withFileTypes: true })); } catch (err) { unreachable(ctx, dir, root, err); return; }
        listing = { mtime: st.mtimeMs, subdirs: [], files: [] };
        if (cached && (cached.mtime !== st.mtimeMs || ctx.dirty?.has(dir))) ctx.changed?.add(dir);
        for (const e of entries) {
            if (e.name.startsWith('.')) continue;
            // Symlinks are skipped on purpose: they can loop back into the tree.
            if (e.isDirectory()) { listing.subdirs.push(e.name); continue; }
            if (!e.isFile()) continue;
            const kind = mediaKind(e.name);
            if (!kind || (kind === 'image' && COVER_RE.test(e.name))) continue;
            listing.files.push([e.name, kind]);
        }
    }
    // Written into the saved cache straight away, so a scan cut short still saves what it listed.
    ctx.next[dir] = listing;
    ctx.seen.add(dir);
    ctx.onDir?.();
    const trusted = listing === cached;
    await Promise.all([
        ...listing.files.map(async ([name, kind]) => {
            const p = path.join(dir, name);
            if (ctx.found.has(p) || (ctx.allow && !ctx.allow(p, kind))) return;
            const old = trusted ? ctx.items?.[p] : null; // mtime -1 marks a record to re-read
            let fst = old && old.mtime >= 0 ? { mtimeMs: old.mtime, size: old.size } : null;
            if (!fst) { try { fst = await ctx.io(() => fsp.stat(p)); } catch { return; /* vanished */ } }
            const f = { root, kind, stat: fst };
            ctx.found.set(p, f);
            ctx.onFile?.(p, f);
        }),
        ...listing.subdirs.map((name) => walk(root, path.join(dir, name), ctx, depth + 1)),
    ]);
}

/**
 * A folder that couldn't be read. A missing subfolder was deleted, but a missing root, or any
 * other error (a dropped network connection, an unmounted share), means "can't see it right
 * now": the files saved under it are kept rather than dropped from the collection.
 */
function unreachable(ctx, dir, root, err) {
    if (dir !== root && err?.code === 'ENOENT') return;
    ctx.failed.push(dir);
    if (dir === root) console.warn('[library] folder not available, keeping its songs:', root, err?.code || err?.message);
}

const under = (p, dirs) => dirs.some((d) => p === d || p.startsWith(d + path.sep));

/** The deepest of these folders that dir is or is in. */
const deepest = (dir, folders) => folders.filter((r) => under(dir, [r])).sort((a, b) => b.length - a.length)[0];

/**
 * A fingerprint of the code that decides what goes to the window (this file reads the tags and
 * files things; paths.js and libraries.js decide kinds), so a window's kept collection isn't used
 * after that code changes. Read once.
 */
let codeKeyCache = null;
function codeKey() {
    if (!codeKeyCache) {
        const h = crypto.createHash('sha1').update(String(INDEX_VERSION));
        for (const f of [__filename, path.join(__dirname, 'paths.js'), path.join(__dirname, 'libraries.js')]) {
            try { h.update(fs.readFileSync(f)); } catch { h.update(f); }
        }
        codeKeyCache = h.digest('hex');
    }
    return codeKeyCache;
}

/** A tiny semaphore: at most n calls of fn run at once. */
function limiter(n) {
    let active = 0;
    const waiting = [];
    return async (fn) => {
        if (active >= n) await new Promise((r) => waiting.push(r));
        active++;
        try { return await fn(); } finally { active--; waiting.shift()?.(); }
    };
}


class Library extends EventEmitter {
    /**
     * getLibraries: where each library's media comes from (see libraries.js). Each folder only
     * brings in its own library's kind of file, and audio in a podcast folder is podcasts.
     * Without it, getFolders lists every folder to walk (all kinds read from each) and
     * getBookFolders the ones whose audio is all audiobooks (other audio is sorted by isBookFile).
     */
    constructor({ dataDir, getLibraries = null, getFolders, getBookFolders = () => [] }) {
        super();
        this.getLibraries = getLibraries;
        this.getFolders = getLibraries ? () => Libraries.roots(getLibraries()) : getFolders;
        this.getBookFolders = getLibraries ? () => getLibraries().audiobooks : getBookFolders;
        this.artDir = path.join(dataDir, 'art');
        this.thumbDir = path.join(dataDir, 'thumbs');
        this.store = new JsonStore(path.join(dataDir, 'library.json'), { version: INDEX_VERSION, items: {}, lastScan: null });
        // Each folder's listing from the last walk, for quick scans. Kept apart from library.json,
        // which is rewritten far more often.
        this.dirStore = new JsonStore(path.join(dataDir, 'library-dirs.json'), { dirs: {} });
        const version = this.store.data.version || 1;
        if (version < INDEX_VERSION) {
            // Version 2 reads music-metadata 13's renamed tag fields (genre, track and disc numbers,
            // album artist). Mark everything stale so the next scan re-reads tags; date added is kept.
            if (version < 2) for (const rec of Object.values(this.store.data.items)) rec.mtime = -1;
            else this.rereadSharedArt();
            this.store.data.version = INDEX_VERSION;
        }
        this.byId = new Map();
        this.scanning = null;
        this.queued = null; // null, or { full } for a scan asked for while one was running
        this.watchers = [];
        this.dirty = new Set(); // folders a watcher saw change, re-read in full by the next scan
        this.watchEnabled = false;
        this.watchGen = 0;
        this.dirs = new Map(); // root -> every folder found under it on the last scan
        this.thumbLimit = limiter(3);
        this.publishMs = PUBLISH_MS;
        this.addedNow = new Set(); // files put in by add() while a scan runs, which may have passed their folder already
        this.holds = 0;
        this.gate = null; // a promise while held: the scan waits on it before each request
        this.reclassify();
        this.reindex();
    }

    /** Whether the audio file at p belongs with the audiobooks. */
    isBook(p, genre) {
        const t = this.audioType(p);
        if (t === 'podcasts') return false;
        return t === 'audiobooks' || isBookFile(p, genre) || under(p, this.getBookFolders());
    }

    /**
     * The folders an audiobook file is in, below the audiobook folder holding it ("Frank Herbert/Dune/CD 1"),
     * or below its library folder when it's in none. '' for a file loose in that folder.
     */
    bookDirFor(p) {
        const dir = path.dirname(p);
        const holding = (roots) => deepest(dir, roots);
        let base = holding(this.getBookFolders());
        for (let d = dir; !base && d !== path.dirname(d); d = path.dirname(d)) if (BOOK_DIR_RE.test(path.basename(d))) base = d;
        base ||= holding(this.getFolders());
        return base ? path.relative(base, dir) : path.basename(dir);
    }

    /** The folders a podcast episode is in, below the podcasts folder holding it: usually its series' name. */
    podcastDirFor(p) {
        const dir = path.dirname(p);
        return path.relative(deepest(dir, this.getLibraries().podcasts) || dir, dir);
    }

    /**
     * A record as sync needs it. Audiobook files and podcast episodes also say which folders they're in
     * (subdir); an episode's kind is 'podcast' (it's kept as a track: only its folder makes it one).
     */
    forSync(p, rec) {
        if (rec.kind !== 'track' && rec.kind !== 'book') return rec;
        if (this.audioType(p) === 'podcasts') return { ...rec, kind: 'podcast', subdir: this.podcastDirFor(p) };
        return rec.kind === 'book' ? { ...rec, subdir: this.bookDirFor(p) } : rec;
    }

    /** 'music', 'podcasts' or 'audiobooks' for an audio file, by the library folder holding it; null without libraries. */
    audioType(p) {
        return this.getLibraries ? Libraries.typeOf(this.getLibraries(), p, 'audio') : null;
    }

    /** Whether a file of this kind under p belongs in the collection (always, without libraries). */
    allows(p, kind) {
        return !this.getLibraries || Boolean(Libraries.typeOf(this.getLibraries(), p, kind));
    }

    /**
     * Marks audio files filed as the wrong kind (a song now in an audiobook folder, or a book
     * whose folder stopped being one) to be read again by the next scan. Returns how many.
     */
    reclassify() {
        let n = 0;
        const place = this.placer();
        for (const [p, rec] of Object.entries(this.store.data.items)) {
            if (rec.kind !== 'track' && rec.kind !== 'book') continue;
            if ((rec.kind === 'book') !== (place(p, rec).list === 'books') && rec.mtime !== -1) { rec.mtime = -1; n++; }
        }
        return n;
    }

    /**
     * Before version 3, files loose in a library folder were given each other's art, as an album's
     * songs are. Marks the ones sharing a picture to be read again by the next scan.
     */
    rereadSharedArt() {
        const loose = new Map(), first = new Map();
        for (const [p, rec] of Object.entries(this.store.data.items)) {
            if (!rec.art || (rec.kind !== 'track' && rec.kind !== 'book')) continue;
            const dir = path.dirname(p);
            if (!loose.has(dir)) loose.set(dir, this.isLoose(dir));
            if (!loose.get(dir)) continue;
            const key = `${dir}|${rec.art}`, other = first.get(key);
            if (other) rec.mtime = other.mtime = -1; else first.set(key, rec);
        }
    }

    reindex() {
        this.byId.clear();
        for (const [p, rec] of Object.entries(this.store.data.items)) this.byId.set(rec.id, { path: p, rec });
    }

    pathFor(id, kind) {
        const e = this.byId.get(String(id));
        if (!e) return null;
        // A file that changed kind and hasn't been read again yet (see reclassify) is still filed as the old one.
        const audio = (k) => k === 'track' || k === 'book';
        return !kind || e.rec.kind === kind || (audio(kind) && audio(e.rec.kind)) ? e.path : null;
    }

    recordFor(id) { return this.byId.get(String(id))?.rec || null; }

    artPath(name) {
        return /^[a-f0-9]{16}\.(jpg|png|webp|gif)$/.test(name) ? path.join(this.artDir, name) : null;
    }

    /**
     * How often a running scan sends what it has so far. Only the changes go across (forWindow),
     * but the window rebuilds its artists and albums from the whole collection each time (about
     * 0.3 s for 45k songs), so a large collection is sent less often: 3 s up to 12k items, then
     * 1 s more per 4k, at most 15 s.
     */
    publishEvery() {
        return Math.min(Math.max(this.publishMs, this.byId.size / 4), Math.max(this.publishMs, PUBLISH_MAX_MS));
    }

    /**
     * For a pass over every record: a function giving the list of the snapshot a record goes in,
     * the same as isBook and audioType would decide. A track's folder decides its album, and a
     * book file's folder its book (see buildLibrary in the renderer). Files that changed kind are
     * shown as their new kind straight away; a book's chapters arrive when the next scan reads it
     * again (see reclassify). What depends only on the folder is worked out once per folder.
     */
    placer() {
        const bookFolders = this.getBookFolders();
        const dirs = new Map();
        return (p, rec) => {
            if (rec.kind !== 'track' && rec.kind !== 'book') return { list: rec.kind === 'video' ? 'videos' : 'pictures' };
            const dir = path.dirname(p);
            let d = dirs.get(dir);
            if (!d) {
                d = {
                    type: this.audioType(p),
                    book: isBookDir(dir) || under(p, bookFolders),
                    // Files loose in an audiobook folder itself are a book each, or grouped by their album tag.
                    root: bookFolders.includes(dir) || BOOK_DIR_RE.test(path.basename(dir)),
                };
                dirs.set(dir, d);
            }
            if (d.type === 'podcasts') return { list: 'podcasts', kind: 'podcast', dir };
            if (d.type === 'audiobooks' || d.book || isBookTagged(p, rec.genre)) return { list: 'books', kind: 'book', dir, root: d.root };
            return { list: 'tracks', kind: 'track', dir };
        };
    }

    snapshot() {
        const out = { tracks: [], books: [], videos: [], pictures: [], podcasts: [] };
        const place = this.placer();
        for (const { path: p, rec } of this.byId.values()) {
            const pl = place(p, rec);
            if (!pl.kind) out[pl.list].push(rec);
            else out[pl.list].push(pl.list === 'books' ? { ...rec, kind: pl.kind, dir: pl.dir, root: pl.root } : { ...rec, kind: pl.kind, dir: pl.dir });
        }
        return { ...out, roots: this.getFolders(), lastScan: this.store.data.lastScan, scanning: Boolean(this.scanning) };
    }

    /**
     * The collection for the window, in snapshot form. The first call (and any with full) has
     * everything; after that only the records added or changed since the last call, plus the ids
     * of those gone (delta: true), so a scan's updates don't copy the whole collection across each
     * time. A record counts as changed when the scan read it again (a new object), the art check
     * or a video's first look filled something in, or a library setting moved it to another list.
     * Fields the window doesn't use are left out.
     *
     * Every answer carries key, a fingerprint of everything the window builds its collection from.
     * The window keeps its built collection with that key (libcache.js); at start-up it passes the
     * key back as have, and when nothing has changed since, the answer is just { cached: true }
     * and the window uses what it kept instead of building it all again.
     */
    forWindow({ full = false, have = null } = {}) {
        // Start-up always asks with full: what was sent before it never reached the window.
        const prev = full || have ? null : this.sentToWindow;
        const next = new Map(), changed = [], keyParts = [];
        const place = this.placer();
        for (const { path: p, rec } of this.byId.values()) {
            const pl = place(p, rec);
            const sig = `${pl.list}|${pl.dir}|${pl.root}|${rec.art}|${rec.duration}|${rec.thumb}`;
            next.set(rec.id, { rec, sig });
            // A record's tags only change when the scan reads the file again, which it does when
            // its time or size changed or it's to be refiled as another kind (reclassify).
            keyParts.push(`${rec.id}|${rec.kind}|${rec.mtime}|${rec.size}|${sig}`);
            const was = prev?.get(rec.id);
            if (!(was && was.rec === rec && was.sig === sig)) changed.push([rec, pl]);
        }
        const roots = this.getFolders();
        const key = crypto.createHash('sha1').update(codeKey()).update(JSON.stringify(roots)).update(keyParts.join('\n')).digest('hex');
        const meta = { key, roots, lastScan: this.store.data.lastScan, scanning: Boolean(this.scanning) };
        this.sentToWindow = next;
        const out = { delta: Boolean(prev), tracks: [], books: [], videos: [], pictures: [], podcasts: [], removed: [] };
        if (have && have === key) return { ...out, cached: true, ...meta };
        for (const [rec, pl] of changed) {
            // Copied field by field: deleting from a copy would leave V8 a slow dictionary object.
            const skipFile = pl.list === 'tracks'; // only books are put in file-name order
            const e = {};
            for (const k in rec) if (k !== 'mtime' && k !== 'artTry' && !(skipFile && k === 'file')) e[k] = rec[k];
            if (pl.kind) { e.kind = pl.kind; e.dir = pl.dir; }
            if (pl.list === 'books') e.root = pl.root;
            out[pl.list].push(e);
        }
        if (prev) for (const id of prev.keys()) if (!next.has(id)) out.removed.push(id);
        return { ...out, ...meta };
    }

    /**
     * full: false trusts folders that haven't changed since the last scan (see walk), for
     * start-up. Anything the user or a file watcher asks for is full, so in-place edits show up.
     * roots: just these collection folders (default all of them). gentle: a background check
     * that leaves room for everything else (see runScan).
     */
    scan({ full = true, roots = null, gentle = false } = {}) {
        if (this.scanning) {
            const q = this.queued;
            this.queued = q ? {
                full: full || q.full,
                roots: roots && q.roots ? [...new Set([...q.roots, ...roots])] : null,
                gentle: gentle && q.gentle,
            } : { full, roots, gentle };
            return this.scanning;
        }
        this.scanning = this.runScan({ full, roots, gentle })
            .catch((err) => {
                console.error('[library] scan failed:', err);
                this.emit('problem', `Couldn’t finish updating your collection: ${err.message}`);
            })
            .finally(() => {
                this.scanning = null;
                const next = this.queued;
                this.queued = null;
                if (next) this.scan(next);
                else this.checkMissingArt().catch((err) => console.warn('[library] art check:', err.message));
            });
        return this.scanning;
    }

    /**
     * Pauses a running scan until release(). gvfs serves every network and phone connection through
     * one helper process, so while the collection scan works through a NAS, a phone on MTP gets
     * about 120 times slower (5 ms per folder listing becomes 600 ms). A device check or sync holds
     * the scan so it has the connection to itself. Holds nest.
     */
    hold() {
        if (this.holds++ === 0) this.gate = new Promise((r) => { this.openGate = r; });
    }

    release() {
        if (this.holds === 0 || --this.holds > 0) return;
        const open = this.openGate;
        this.gate = null;
        this.openGate = null;
        open();
    }

    async waitWhileHeld() {
        while (this.gate) await this.gate;
    }

    flush() {
        this.store.flush();
        this.dirStore.flush();
    }

    /**
     * Walks the folders and reads new or changed files at the same time: each file is read as
     * soon as the walk finds it, and what's been read is published every few seconds, so the
     * collection fills in while a long scan runs. Every file read is kept, so a scan cut short
     * by closing the app carries on where it stopped next time.
     */
    /**
     * Opening the app doesn't walk the whole collection. Local folders get a quick check, which
     * takes a moment, and the file watchers keep them current from then on. Network folders aren't
     * watched, and walking one means a round trip per folder, so they're checked in the background
     * at most once a day, a minute after opening. Rescan checks everything straight away.
     */
    async startup() {
        const roots = this.getFolders();
        const network = await Promise.all(roots.map(isNetworkFolder));
        const local = roots.filter((_, i) => !network[i]);
        const checked = this.dirStore.data.checked || {};
        const due = roots.filter((r, i) => network[i] && !(Date.now() - (checked[r] || 0) < NETWORK_CHECK_MS));
        if (due.length) {
            clearTimeout(this.networkTimer);
            this.networkTimer = setTimeout(() => this.scan({ full: false, roots: due, gentle: true }), NETWORK_CHECK_DELAY_MS);
        }
        if (local.length) return this.scan({ full: false, roots: local });
        // No scan now to run the art check when it ends, so it gets its own start once the app has settled.
        clearTimeout(this.artTimer);
        this.artTimer = setTimeout(() => this.checkMissingArt().catch((err) => console.warn('[library] art check:', err.message)), ART_CHECK_DELAY_MS);
        this.artTimer.unref?.();
        this.warmArtThumbs().catch((err) => console.warn('[library] art thumbnails:', err.message));
        return null;
    }

    /**
     * gentle: Node reads files on a pool of 4 threads, and every request to a network share holds
     * one for a whole round trip. A walk of 16 at once left none for local files, so covers took
     * seconds to appear while it ran. A gentle scan keeps to 2 requests at once (1 tag read).
     */
    async runScan({ full = true, roots: only = null, gentle = false } = {}) {
        const items = this.store.data.items;
        const found = new Map();
        this.addedNow.clear();
        const dirs = new Map(this.dirs);
        const failed = [];
        const seen = new Set(), changed = new Set();
        const limit = limiter(gentle ? GENTLE_WALK_PARALLEL : WALK_PARALLEL);
        // The hold is checked when a request is about to run, not when it's queued: a big walk
        // queues thousands at once, and those mustn't slip past a hold that starts later.
        const io = (fn) => limit(async () => { await this.waitWhileHeld(); return fn(); });
        const dirty = this.dirty;
        this.dirty = new Set();
        const cache = this.dirStore.data.dirs;
        // How many folders the last finished scan saw, for a percentage while walking. (A scan cut
        // short leaves the saved listings incomplete, so they're only a fallback.) None on a first scan.
        const all = this.getFolders();
        const roots = only ? all.filter((r) => only.includes(r)) : all;
        const dirsExpected = (only ? null : this.store.data.lastScan?.dirs)
            || Object.keys(cache).filter((d) => under(d, roots)).length || null;

        const queue = [];
        let qi = 0, walking = true, total = 0, done = 0, fresh = 0;
        let waiters = [];
        const wake = () => { const w = waiters; waiters = []; w.forEach((r) => r()); };

        let lastTick = 0;
        const tick = (force) => {
            const t = Date.now();
            if (!force && t - lastTick < 250) return;
            lastTick = t;
            this.emit('progress', { walking, found: found.size, dirs: seen.size, dirsExpected, done, total });
        };
        const onFile = (p, f) => {
            const old = items[p];
            if (!(old && old.mtime === f.stat.mtimeMs && old.size === f.stat.size)) {
                queue.push([p, f, old]);
                total++;
                wake();
            }
            tick();
        };

        // Publish what's been read every few seconds; save the index less often (it can be large).
        let saved = Date.now();
        const publish = setInterval(() => {
            if (fresh) { fresh = 0; this.reindex(); this.emit('changed'); }
            if (Date.now() - saved > SAVE_EVERY_MS) { saved = Date.now(); this.store.save(); this.dirStore.save(); }
        }, this.publishEvery());

        let mm = null;
        const dirArt = new Map();
        const now = Date.now();
        const worker = async () => {
            for (;;) {
                if (qi < queue.length) {
                    await this.waitWhileHeld();
                    if (qi >= queue.length) continue; // another worker took it meanwhile
                    const [p, f, old] = queue[qi];
                    queue[qi++] = null; // let it be collected
                    if (f.kind === 'audio' && !mm) mm = await import('music-metadata');
                    try { items[p] = await this.readItem(mm, p, f, old?.added ?? now, dirArt, old); fresh++; }
                    catch (err) { console.warn('[library] skipped', p, err.message); }
                    done++;
                    tick(done === total && !walking);
                } else if (!walking) return;
                else await new Promise((r) => waiters.push(r));
            }
        };
        const workers = Array.from({ length: gentle ? 1 : READ_PARALLEL }, worker);

        try {
            for (const root of roots) {
                const list = [];
                await walk(root, root, {
                    allow: this.getLibraries ? (p, kind) => this.allows(p, kind) : null,
                    found, dirs: list, onFile, onDir: () => tick(), io, next: cache, seen, changed, dirty, failed,
                    quick: !full, cache, items,
                });
                dirs.set(root, list);
            }
            walking = false;
            wake();
            tick(true);
            await Promise.all(workers);
        } finally {
            walking = false;
            wake();
            clearInterval(publish);
        }
        for (const r of dirs.keys()) if (!all.includes(r)) dirs.delete(r);
        this.dirs = dirs;
        const lookAgain = this.artMayBeIn(changed);

        // Only now is it known what's gone: files under a walked folder that weren't found, and
        // files under a folder no longer in the collection. Folders that couldn't be read keep theirs.
        let removed = 0;
        const gone = (p) => (under(p, roots) ? !found.has(p) : !under(p, all)) && !under(p, failed) && !this.addedNow.has(p);
        for (const p of Object.keys(items)) if (gone(p)) { delete items[p]; removed++; }
        for (const d of Object.keys(cache)) if (!seen.has(d) && (under(d, roots) || !under(d, all)) && !under(d, failed)) delete cache[d];

        const at = Date.now();
        const checked = (this.dirStore.data.checked ||= {});
        for (const r of roots) if (!under(r, failed)) checked[r] = at;
        for (const r of Object.keys(checked)) if (!all.includes(r)) delete checked[r];
        if (!only) this.store.data.lastScan = { at, files: found.size, dirs: seen.size };
        this.reindex();
        // library.json is large (tens of MB for a big collection), so it's only rewritten when
        // something in it changed. The folder listings are saved every time: their dates move.
        if (total || removed || lookAgain || !only) this.store.save();
        this.dirStore.save();
        this.emit('progress', { done, total, found: found.size, finished: true });
        if (total || removed) this.emit('changed');
        this.warmArtThumbs().catch((err) => console.warn('[library] art thumbnails:', err.message));
        if (this.watchEnabled) this.applyWatchers().catch((err) => console.warn('[library] watch failed:', err.message));
    }

    /** Puts one audio file in the collection straight away. Returns its id, or null when it's outside the library's folders. */
    async add(p) {
        const root = deepest(path.dirname(p), this.getFolders());
        if (!root || !this.allows(p, 'audio')) return null;
        const old = this.store.data.items[p];
        const stat = await fsp.stat(p);
        if (!old || old.mtime !== stat.mtimeMs || old.size !== stat.size) {
            const rec = await this.readItem(await import('music-metadata'), p, { root, kind: 'audio', stat }, old?.added ?? Date.now(), new Map(), old);
            this.store.data.items[p] = rec;
            this.byId.set(rec.id, { path: p, rec });
            this.store.save();
        }
        this.addedNow.add(p);
        this.emit('changed');
        return idFor(p);
    }

    /** Takes a file that was just deleted out of the collection. */
    drop(p) {
        if (!this.store.data.items[p]) return;
        delete this.store.data.items[p];
        this.addedNow.delete(p);
        this.byId.delete(idFor(p));
        this.store.save();
        this.emit('changed');
    }

    async readItem(mm, p, f, added, dirArt, old) {
        const { stat, root, kind } = f;
        if (kind === 'audio') {
            const dir = path.dirname(p);
            const loose = this.isLoose(dir);
            let art = loose ? null : dirArt.get(dir);
            let meta = { common: {}, format: {} };
            // MP4 chapters are only read for files that look like books: it's an extra look through the file.
            const bookish = this.isBook(p);
            // Until a folder has art, every song in it is read for a picture: often only some
            // have one, and any one of them gives the album its art.
            try { meta = await mm.parseFile(p, { duration: false, skipCovers: Boolean(art), includeChapters: bookish }); }
            catch { /* unreadable tags: fall back to the file and folder names */ }
            if (!art) {
                const pic = frontCover(meta.common.picture);
                const own = pic ? await this.saveArt(Buffer.from(pic.data), pic.format) : null;
                if (own) art = own;
                else if (loose) art = await this.looseCover(p, dirArt);
                else if (art === undefined) art = await this.folderCover(dir);
                if (!loose && (art || !dirArt.has(dir))) dirArt.set(dir, art);
            }
            const rec = trackRecord({ file: p, root, stat, common: meta.common, format: meta.format, added, art });
            if (!rec.art) rec.artTry = ART_LOOKUP;
            if (bookish || this.isBook(p, rec.genre)) {
                rec.kind = 'book';
                rec.chapters = chapterList(meta.common.chapters ?? meta.format.chapters);
            }
            return rec;
        }
        const base = { id: idFor(p), folder: folderLabel(p, root), added, mtime: stat.mtimeMs, size: stat.size };
        if (kind === 'video') {
            const same = old && old.mtime === stat.mtimeMs;
            return {
                ...base, kind: 'video',
                title: path.basename(p, path.extname(p)).replace(/_/g, ' '),
                duration: same ? old.duration ?? null : null,
                thumb: same ? old.thumb ?? null : null,
            };
        }
        return { ...base, kind: 'picture', name: path.basename(p) };
    }

    async saveArt(buf, format) {
        if (buf) buf = trimToImage(buf);
        if (!buf || !buf.length || buf.length > MAX_ART_BYTES) return null;
        const ext = IMG_EXT[String(format || '').toLowerCase()] || (buf[0] === 0x89 ? '.png' : '.jpg');
        const name = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16) + ext;
        const file = path.join(this.artDir, name);
        if (!fs.existsSync(file)) {
            await fsp.mkdir(this.artDir, { recursive: true });
            await fsp.writeFile(file, buf);
        }
        return name;
    }

    /**
     * Art kept as an image file: the likeliest cover in the folder, then in a Scans or Artwork
     * subfolder, and for a disc or bonus folder ("CD 2") the same in the album folder above.
     */
    async folderCover(dir) {
        const search = [dir];
        if (DISC_DIR_RE.test(path.basename(dir))) search.push(path.dirname(dir));
        for (const d of search) {
            let entries;
            try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
            const folder = path.basename(d);
            const own = pickCover(entries.filter((e) => e.isFile()).map((e) => e.name), folder);
            let hit = own && path.join(d, own);
            for (const sub of entries) {
                if (hit) break;
                if (!sub.isDirectory() || !ART_SUBDIR_RE.test(sub.name)) continue;
                let inner;
                try { inner = await fsp.readdir(path.join(d, sub.name)); } catch { continue; }
                const n = pickCover(inner, folder);
                if (n) hit = path.join(d, sub.name, n);
            }
            const art = hit && await this.artFromFile(hit);
            if (art) return art;
        }
        return null;
    }

    /** Keeps an image file as art; null when it's too big or can't be read. */
    async artFromFile(file) {
        try {
            const st = await fsp.stat(file);
            if (!st.isFile() || st.size > MAX_ART_BYTES) return null; // not a pipe, or too big to keep anyway
            const ext = path.extname(file).toLowerCase();
            return await this.saveArt(await fsp.readFile(file),
                ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg');
        } catch { return null; }
    }

    /**
     * Whether files right in this folder have nothing to do with each other: it's one of the
     * library's own folders (or an audiobook folder), not an album's, a book's or a series'.
     */
    isLoose(dir) {
        return BOOK_DIR_RE.test(path.basename(dir)) || this.getFolders().includes(dir) || this.getBookFolders().includes(dir);
    }

    /**
     * Art kept as an image file for a file loose in a library folder: one with the file's own name
     * ("Emma.jpg" beside "Emma.m4b"), or the folder's cover.jpg. Any other image there is something
     * else's. listings: folders listed already, { dir: promise of its names }.
     */
    async looseCover(p, listings) {
        const dir = path.dirname(p);
        if (!listings.has(dir)) listings.set(dir, fsp.readdir(dir).catch(() => []));
        const names = (await listings.get(dir)).filter((n) => ART_FILE_RE.test(n));
        const base = path.parse(p).name;
        const hit = names.find((n) => path.parse(n).name === base) || names.find((n) => coverRank(n) === 0);
        return hit ? this.artFromFile(path.join(dir, hit)) : null;
    }

    /**
     * After folders changed: files without art that were looked at before are looked at again, since a
     * cover may have been put beside them (in their folder, its Scans folder, or above a disc folder).
     * The art check does the looking when the scan ends. Returns how many.
     */
    artMayBeIn(changed) {
        if (!changed.size) return 0;
        const near = new Set(changed);
        for (const d of changed) if (ART_SUBDIR_RE.test(path.basename(d))) near.add(path.dirname(d));
        let n = 0;
        for (const [p, rec] of Object.entries(this.store.data.items)) {
            if (rec.art || rec.artTry === undefined) continue;
            const dir = path.dirname(p);
            if (!near.has(dir) && !(DISC_DIR_RE.test(path.basename(dir)) && near.has(path.dirname(dir)))) continue;
            delete rec.artTry;
            n++;
        }
        return n;
    }

    /**
     * Looks again for art for songs that have none and were last looked at by an older version
     * of the lookup (or before the art check existed), so a better lookup reaches songs already
     * in the collection without re-reading every file, or whose folder has changed since (see
     * artMayBeIn). One folder at a time (one file, for loose ones); it stops when a
     * scan starts (the scan runs it again when it ends) and waits while the scan is held.
     */
    async checkMissingArt() {
        if (this.artChecking || this.scanning) return;
        const items = this.store.data.items;
        const byDir = new Map(), looseDirs = new Map(), listings = new Map();
        const isLoose = (dir) => { if (!looseDirs.has(dir)) looseDirs.set(dir, this.isLoose(dir)); return looseDirs.get(dir); };
        for (const [p, rec] of Object.entries(items)) {
            if (rec.kind !== 'track' && rec.kind !== 'book') continue;
            const dir = path.dirname(p), loose = isLoose(dir);
            const key = loose ? p : dir;
            let e = byDir.get(key);
            if (!e) byDir.set(key, (e = { art: false, stale: false, loose, paths: [] }));
            if (rec.art) e.art = true;
            else { e.paths.push(p); if (rec.artTry !== ART_LOOKUP) e.stale = true; }
        }
        const todo = [...byDir].filter(([, e]) => e.stale && !e.art);
        if (!todo.length) return;
        this.artChecking = true;
        let mm = null, found = 0, shown = 0, last = Date.now();
        try {
            for (const [dir, e] of todo) {
                await this.waitWhileHeld();
                if (this.scanning) break;
                let art = e.loose ? await this.looseCover(dir, listings) : await this.folderCover(dir);
                for (let i = 0; !art && i < e.paths.length && i < ART_TAG_LOOKS; i++) {
                    await this.waitWhileHeld();
                    if (this.scanning) break;
                    mm ||= await import('music-metadata');
                    try {
                        const pic = frontCover((await mm.parseFile(e.paths[i], { duration: false })).common.picture);
                        if (pic) art = await this.saveArt(Buffer.from(pic.data), pic.format);
                    } catch { /* unreadable */ }
                }
                if (!art && this.scanning) break; // cut short: this folder is looked at again next time
                for (const p of e.paths) {
                    const rec = items[p];
                    if (!rec || (rec.kind !== 'track' && rec.kind !== 'book') || rec.art) continue;
                    if (art) { rec.art = art; delete rec.artTry; } else rec.artTry = ART_LOOKUP;
                }
                if (art) found++;
                if (found > shown && Date.now() - last > this.publishEvery()) {
                    shown = found; last = Date.now();
                    this.emit('changed');
                }
            }
        } finally {
            this.artChecking = false;
            this.store.save();
        }
        if (found > shown) this.emit('changed');
        if (found) this.warmArtThumbs().catch((err) => console.warn('[library] art thumbnails:', err.message));
    }

    /** Duration and a poster frame for a video, captured by the renderer. */
    async setVideoInfo(id, { duration, jpeg, failed }) {
        const rec = this.recordFor(id);
        if (!rec || rec.kind !== 'video') return null;
        if (Number.isFinite(duration) && duration > 0) rec.duration = Math.round(duration);
        if (jpeg) rec.thumb = await this.saveArt(jpeg, 'image/jpeg');
        else if (failed) rec.thumb = 'none';
        this.store.save();
        return rec;
    }

    /**
     * A small copy of album art for grids and lists, cached under <userData>/thumbs. Art files are
     * named by a hash of their contents, so a cached copy never goes stale. Returns the original
     * when it's small already or can't be decoded.
     */
    async artThumb(name) {
        const src = this.artPath(name);
        if (!src) return null;
        const out = path.join(this.thumbDir, `art-${path.parse(name).name}-${ART_THUMB_PX}.jpg`);
        const ready = () => fsp.access(out).then(() => true, () => false);
        if (this.smallArt?.has(name)) return src;
        if (await ready()) return out;
        return this.thumbLimit(async () => {
            if (await ready()) return out; // made while this one waited
            const buf = trimToImage(await fsp.readFile(src));
            const keep = () => { (this.smallArt ||= new Set()).add(name); return src; };
            if (buf.length <= SMALL_ART_BYTES || pixelCount(buf) > MAX_DECODE_PIXELS) return keep();
            const { nativeImage } = require('electron');
            const img = nativeImage.createFromBuffer(buf);
            if (img.isEmpty()) return keep();
            const { width, height } = img.getSize();
            if (Math.max(width, height) <= ART_THUMB_PX) return keep();
            const t = img.resize(width >= height ? { width: ART_THUMB_PX, quality: 'good' } : { height: ART_THUMB_PX, quality: 'good' });
            await fsp.mkdir(this.thumbDir, { recursive: true });
            await fsp.writeFile(out, t.toJPEG(85));
            return out;
        });
    }

    /**
     * Makes the small copy of every album's art ahead of time, one at a time with a pause between,
     * so scrolling a big collection doesn't wait on them. Runs after a scan; a newer scan restarts it.
     */
    async warmArtThumbs() {
        const gen = (this.warmGen = (this.warmGen || 0) + 1);
        const names = new Set();
        for (const { rec } of this.byId.values()) if ((rec.kind === 'track' || rec.kind === 'book') && rec.art) names.add(rec.art);
        const done = (this.warmed ||= new Set());
        for (const name of names) {
            if (gen !== this.warmGen) return;
            if (done.has(name)) continue;
            const out = path.join(this.thumbDir, `art-${path.parse(name).name}-${ART_THUMB_PX}.jpg`);
            const had = await fsp.access(out).then(() => true, () => false);
            if (!had) {
                try { await this.artThumb(name); } catch { /* unreadable: served full size instead */ }
                await new Promise((r) => setTimeout(r, 15)); // decoding blocks the main process: leave it gaps
            }
            done.add(name);
        }
    }

    /** A small JPEG for the pictures grid, cached under <userData>/thumbs. */
    async pictureThumb(id) {
        const p = this.pathFor(id, 'picture');
        if (!p) return null;
        const rec = this.recordFor(id);
        const out = path.join(this.thumbDir, `${id}-${Math.round(rec.mtime)}.jpg`);
        try { await fsp.access(out); return out; } catch { /* not cached yet */ }
        // Read the file asynchronously (it may be on a slow network share) and only a
        // few at a time, so a grid full of pictures can't stall the main process.
        return this.thumbLimit(async () => {
            if ((rec.size || 0) > MAX_THUMB_SOURCE_BYTES) return null;
            const buf = await fsp.readFile(p);
            if (pixelCount(buf) > MAX_DECODE_PIXELS) return p;
            const { nativeImage } = require('electron');
            const img = nativeImage.createFromBuffer(buf);
            if (img.isEmpty()) return p; // a format nativeImage can't decode: let Chromium show the original
            const t = img.getSize().width > 480 ? img.resize({ width: 480, quality: 'good' }) : img;
            await fsp.mkdir(this.thumbDir, { recursive: true });
            await fsp.writeFile(out, t.toJPEG(82));
            return out;
        });
    }

    watch(enabled) {
        this.watchEnabled = Boolean(enabled);
        this.applyWatchers().catch((err) => console.warn('[library] watch failed:', err.message));
    }

    // On Linux, fs.watch(root, { recursive: true }) walks the whole tree with
    // synchronous readdir/lstat calls before it returns. On a big network share
    // that froze the main process for minutes. Instead, each folder the last
    // scan found gets its own plain watch, added in small batches; network
    // shares are skipped. macOS and Windows have native recursive watchers.
    async applyWatchers() {
        const gen = ++this.watchGen;
        for (const w of this.watchers) { try { w.close(); } catch { /* already closed */ } }
        this.watchers = [];
        if (!this.watchEnabled) return;
        // A watcher names the folder that changed, so the scan it starts can be quick: only
        // that folder is re-read. A watch that can't say where (no filename) asks for a full scan.
        // Only the collection folder that changed is walked again, not a network share beside it.
        const onChange = (dir, recursive, root) => (_event, filename) => {
            (this.changedRoots ||= new Set()).add(root);
            if (!recursive) this.dirty.add(dir);
            else if (filename) {
                const p = path.join(dir, String(filename));
                this.dirty.add(p); // the file's own folder, or a folder that was itself the change
                this.dirty.add(path.dirname(p));
            } else this.wantFull = true;
            clearTimeout(this.watchTimer);
            this.watchTimer = setTimeout(() => {
                const full = Boolean(this.wantFull);
                const roots = [...this.changedRoots];
                this.wantFull = false;
                this.changedRoots.clear();
                this.scan({ full, roots });
            }, 4000);
        };
        // false means stop adding: the system is out of watches or file handles.
        const add = (dir, opts, root) => {
            try {
                const w = fs.watch(dir, opts, onChange(dir, Boolean(opts.recursive), root));
                w.on('error', () => { try { w.close(); } catch { /* ignore */ } }); // folder removed or unmounted
                this.watchers.push(w);
                return true;
            } catch (err) {
                if (err.code === 'ENOSPC' || err.code === 'EMFILE') {
                    console.warn(`[library] out of file watches after ${this.watchers.length} folders; use Rescan to pick up other changes`);
                    return false;
                }
                return true; // the folder vanished since the scan
            }
        };
        let budget = MAX_WATCHED_DIRS;
        for (const root of this.getFolders()) {
            if (process.platform !== 'linux') { add(root, { recursive: true }, root); continue; }
            const network = await isNetworkFolder(root);
            if (gen !== this.watchGen) return;
            if (network) { console.info('[library] not watching network folder', root); continue; }
            const dirs = this.dirs.get(root) || [root];
            for (let i = 0; i < dirs.length; i++) {
                if (budget-- <= 0) {
                    console.warn(`[library] watching the first ${MAX_WATCHED_DIRS} folders only; use Rescan to pick up other changes`);
                    return;
                }
                if (!add(dirs[i], {}, root)) return;
                if (i % 500 === 499) {
                    await new Promise((r) => setImmediate(r));
                    if (gen !== this.watchGen) return;
                }
            }
        }
    }
}

module.exports = { chapterList, Library, isNetworkFolder, limiter, trimToImage, pixelCount, coverRank, pickCover, frontCover, titleFromFile, trackNoFromFile, folderTags, folderLabel, trackRecord };
