'use strict';
// Sync targets. A "device" is any folder the user points at: a portable
// player, a phone mounted as storage, a USB drive or an SD card. Syncing
// copies files into Music/<Artist>/<Album>/ (videos into Videos/, pictures into
// Pictures/<folder>/, audiobooks into Audiobooks/<folder>/, podcast episodes into
// Podcasts/<series>/) there. On an Android phone, videos go in Movies/, and those four folders are
// the phone's own even when the user pointed at its Music folder (see phoneFolder). An audiobook's
// or series' cover goes with it as folder.jpg.
//
// A device can already hold music when it's set up, so its folder is scanned
// and each file matched to the collection, cheapest check first:
//   1. the path sync would have used, same size;
//   2. the same file name and size in any folder;
//   3. the tags (artist, title, then album or length), which also finds
//      copies converted to another format.
// Every file seen is kept in <userData>/devices/<slot>.json with its size, date,
// tags and match, so a rescan only reads new or changed files.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { safeName, mediaKind, idFor } = require('./paths');
const { JsonStore } = require('./store');
const { pipeline } = require('stream/promises');
const { playlistDirRel, playlistFileName, buildM3u8, relFrom } = require('./playlists');

const SLOTS = { device: 'my player', phone: 'my phone' };

/**
 * Where a picture goes inside a pictures folder: its folders in the collection ("Trips / Rome",
 * see folderLabel in library.js), then the file. Pictures loose in a folder called Pictures go
 * straight in, not into Pictures/Pictures.
 */
function pictureRel(rec, src) {
    const label = rec.folder || '';
    const dirs = label.toLowerCase() === 'pictures' ? [] : label.split(' / ').filter(Boolean).map((d) => safeName(d));
    return path.join(...dirs, safeName(path.basename(src), 'picture'));
}

const MAX_NAME = 120; // the phone app cuts names to this too (Receiver.kt)

/** An audiobook file's or episode's name on a device. A long one loses its middle, not its part number or its extension. */
function longFileName(file) {
    const ext = path.extname(file);
    const stem = path.basename(file, ext).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'part';
    const max = MAX_NAME - ext.length;
    return (stem.length > max ? stem.slice(0, max - 40) + stem.slice(-40) : stem) + ext;
}

/**
 * Where an audiobook file or podcast episode goes inside its folder on the device: the folders it has
 * in the collection (rec.subdir, see Library.forSync), then the file. Keeping the folders keeps each
 * book or series together and a book's "CD 2" folders apart, which is how the phone app tells them too.
 */
function subdirRel(rec, src) {
    const dirs = (rec.subdir || '').split(/[\\/]/).filter(Boolean).map((d) => safeName(d));
    return path.join(...dirs, longFileName(src));
}

/** The kinds that go in a folder of their own (top), and keep their collection folders there. */
const OWN_FOLDER = {
    picture: { top: 'Pictures', rel: pictureRel },
    book: { top: 'Audiobooks', rel: subdirRel },
    podcast: { top: 'Podcasts', rel: subdirRel },
};

/** Where each kind but music goes on an Android phone: the phone's standard folder for it, which is what the phone app reads. */
const PHONE_FOLDER = {
    ...OWN_FOLDER,
    video: { top: 'Movies', rel: (rec, src) => safeName(path.basename(src), 'track') },
};

/**
 * The phone's own folder called top ("Pictures"), there yet or not; null when the device isn't
 * an Android phone, which is known by the Android folder at the top of its storage. The device
 * folder can be the top of the storage or one of its media folders, and then top is beside it.
 */
async function phoneFolder(root, top) {
    const at = [root];
    if (['music', 'videos', 'movies', 'pictures', 'audiobooks', 'podcasts'].includes(path.basename(root).toLowerCase())) at.push(path.dirname(root));
    for (const dir of at) {
        if (await fsp.stat(path.join(dir, 'Android')).then((st) => st.isDirectory(), () => false)) return path.join(dir, top);
    }
    return null;
}

const isOutside = (rel) => rel === '..' || rel.startsWith('..' + path.sep);

/**
 * Where a synced file goes, relative to the device folder: Music/Artist/Album/file, Videos/file,
 * Pictures/folder/file, Audiobooks/folder/file or Podcasts/series/file. When the chosen folder is itself called Music (or Videos, for videos),
 * that level is left out, so a phone's Music folder doesn't end up with Music/Music inside.
 */
function destRel(root, rec, src) {
    const own = OWN_FOLDER[rec.kind];
    if (own) return path.join(path.basename(root || '').toLowerCase() === own.top.toLowerCase() ? '' : own.top, own.rel(rec, src));
    const file = safeName(path.basename(src), 'track');
    const top = rec.kind === 'video' ? 'Videos' : 'Music';
    const parts = path.basename(root || '').toLowerCase() === top.toLowerCase() ? [] : [top];
    if (rec.kind !== 'video') parts.push(safeName(rec.albumArtist || rec.artist), safeName(rec.album));
    return path.join(...parts, file);
}

function destFor(root, rec, src) {
    return path.join(root, destRel(root, rec, src));
}

/**
 * What to call a set-up device: the model from a phone's MTP address ("mtp:host=Google_Pixel_7a_3B15…"
 * gives "Google Pixel 7a"), else the slot's name.
 */
function deviceName(d) {
    const host = /mtp:host=([^/]+)/.exec(d.path || '')?.[1];
    if (!host) return d.name;
    const parts = decodeURIComponent(host).split('_').filter(Boolean);
    if (parts.length > 1 && /\d/.test(parts.at(-1)) && parts.at(-1).length >= 8) parts.pop(); // the serial number
    return parts.join(' ') || d.name;
}

const SYNC_KINDS = ['track', 'video', 'picture', 'book']; // as kept in the library; episodes are tracks there
const MAX_DEPTH = 12;
const INDEX_SAVE_MS = 10000; // during a check, save the device's index this often
const DURATION_SLACK = 2; // seconds

/** "Beyoncé — Déjà Vu (feat. Jay-Z)" -> "beyoncedejavufeatjayz": case, accents, spacing and punctuation don't count. */
function norm(s) {
    return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/&/g, 'and').replace(/^the\s+/, '').replace(/[^\p{L}\p{N}]+/gu, '');
}

const nameKey = (file, size) => `${path.basename(file).toLowerCase()}|${size}`;

/**
 * Lookup tables for matching device files, built from the collection's songs, videos, pictures, audiobooks and podcasts.
 * byRel: the relative path sync would write -> record; byName: "file|size" -> record;
 * byFolder: "file|size" -> the audiobook files and episodes with that name and size (see matchByFolder);
 * byTitle: normalised "artist|title" -> records (keyed under both artist and album artist).
 */
function buildLookup(records, root = '') {
    const byRel = new Map(), byName = new Map(), byTitle = new Map(), byFolder = new Map();
    for (const rec of records) {
        if (rec.kind === 'book' || rec.kind === 'podcast') {
            for (const name of new Set([rec.file || '', longFileName(rec.file || '')])) {
                const k = nameKey(name, rec.size);
                if (!byFolder.has(k)) byFolder.set(k, []);
                byFolder.get(k).push(rec);
            }
            continue;
        }
        if (rec.kind === 'picture') {
            // By name and size only; the name may have been changed to one the device can hold.
            for (const name of new Set([rec.name, safeName(rec.name, 'picture')])) {
                if (!byName.has(nameKey(name, rec.size))) byName.set(nameKey(name, rec.size), rec);
            }
            continue;
        }
        if (rec.kind !== 'track' && rec.kind !== 'video') continue;
        const rel = destRel(root, rec, rec.file || '');
        byRel.set(rel.toLowerCase(), rec);
        if (rec.file && !byName.has(nameKey(rec.file, rec.size))) byName.set(nameKey(rec.file, rec.size), rec);
        if (rec.kind !== 'track') continue;
        for (const who of new Set([norm(rec.artist), norm(rec.albumArtist)])) {
            const k = `${who}|${norm(rec.title)}`;
            if (!byTitle.has(k)) byTitle.set(k, []);
            byTitle.get(k).push(rec);
        }
    }
    return { byRel, byName, byTitle, byFolder };
}

/**
 * The audiobook file or episode a device file is. Books cut into equal parts have an "01.mp3" of the same size
 * each, so the folder has to agree too: the one with the most folders in common, counting up from
 * the file, and at least the nearest. (A file loose in the audiobooks folder has none to compare.)
 */
function matchByFolder(lookup, rel, size) {
    const list = lookup.byFolder.get(nameKey(rel, size));
    if (!list) return null;
    const folders = (dir) => dir.split(/[\\/]/).filter((d) => d && d !== '.').map((d) => safeName(d).toLowerCase()).reverse();
    const there = folders(path.dirname(rel));
    let best = null, most = -1, tie = false;
    for (const rec of list) {
        const own = folders(rec.subdir || '');
        let n = 0;
        while (n < own.length && own[n] === there[n]) n++;
        if (own.length && !n) continue;
        if (n === most) tie = true;
        else if (n > most) { best = rec; most = n; tie = false; }
    }
    return tie ? null : best;
}

/** Checks 1 and 2: the collection record for a device file, from its path and size alone. */
function matchByFile(lookup, rel, size) {
    const hit = lookup.byRel.get(rel.toLowerCase());
    if (hit && hit.size === size) return hit;
    return lookup.byName.get(nameKey(rel, size)) || matchByFolder(lookup, rel, size);
}

/** Check 3: the collection record for a device file's tags { artist, albumArtist, album, title, duration }. */
function matchByTags(lookup, tags) {
    if (!tags || !tags.title) return null;
    const seen = new Set(), cands = [];
    for (const who of [tags.artist, tags.albumArtist]) {
        for (const rec of lookup.byTitle.get(`${norm(who)}|${norm(tags.title)}`) || []) {
            if (!seen.has(rec.id)) { seen.add(rec.id); cands.push(rec); }
        }
    }
    if (!cands.length) return null;
    const closeLength = (rec) => Number.isFinite(tags.duration) && Number.isFinite(rec.duration)
        && Math.abs(tags.duration - rec.duration) <= DURATION_SLACK;
    const sameAlbum = (rec) => tags.album && norm(rec.album) === norm(tags.album);
    // Same album wins; then a length within a couple of seconds. A title alone isn't enough:
    // a live version or a remaster shares it.
    return cands.find((r) => sameAlbum(r) && closeLength(r)) || cands.find(sameAlbum) || cands.find(closeLength) || null;
}

/**
 * The collection ids of the files a phone lists over Wi-Fi ({ path, size, title, artist,
 * albumArtist, album, duration }), by the same checks as a USB scan: path or name and size,
 * then tags. Each file also gets its own match as id (null when there's none).
 */
function matchFiles(records, files) {
    const lookup = buildLookup(records);
    const ids = new Set();
    for (const f of files) {
        const hit = matchByFile(lookup, f.path, f.size) || (Object.hasOwn(OWN_FOLDER, f.kind) ? null : matchByTags(lookup, f));
        f.id = hit ? hit.id : null;
        if (hit) ids.add(hit.id);
    }
    return [...ids];
}

/**
 * Every song, video and picture file under root, as [relative path, stat, kind]. Hidden folders and symlinks
 * are skipped. onTop(done, count) reports how many of root's own folders have been listed (plus
 * one for root itself), a rough measure of how far along a first scan is.
 *
 * opts.next collects each folder's listing ({ 'rel/dir': { mtime, subdirs, files } }). With
 * opts.quick, a folder whose modified date matches opts.cache isn't listed again: adding, removing
 * or renaming a file changes the date, so the saved listing still holds, and its files' size and
 * date come from opts.known (the device index) instead of a stat each. Over MTP that's about 1 ms
 * per folder instead of 60, so an unchanged phone is checked in a second or two. A file edited in
 * place doesn't change its folder's date; the rescan button does a full check for that.
 */
/** Saved folder listings from before pictures were listed have no v, so they're listed again. */
const LISTING_V = 2;

async function listMedia(root, onFile, onTop, opts = {}) {
    const { quick = false, cache = {}, next = {}, known = {}, onDir } = opts;
    const out = [];
    let topDone = 0, topCount = 1;
    async function walk(dir, depth) {
        if (depth > MAX_DEPTH) return;
        const relDir = path.relative(root, dir);
        let st;
        try { st = await fsp.stat(dir); } catch { return; }
        const cached = cache[relDir || '.'];
        let listing;
        if (quick && cached && cached.v === LISTING_V && cached.mtime === st.mtimeMs) listing = cached;
        else {
            let entries;
            try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
            listing = { v: LISTING_V, mtime: st.mtimeMs, subdirs: [], files: [] };
            for (const e of entries) {
                if (e.name.startsWith('.')) continue;
                if (e.isDirectory()) { listing.subdirs.push(e.name); continue; }
                const kind = e.isFile() && mediaKind(e.name);
                if (kind) listing.files.push([e.name, kind]);
            }
        }
        next[relDir || '.'] = listing;
        onDir?.(relDir || '.');
        const trusted = listing === cached;
        if (depth === 0) {
            topCount += listing.subdirs.length;
            onTop?.(topDone, topCount);
        }
        for (const [name, kind] of listing.files) {
            const rel = path.join(relDir, name);
            const old = trusted ? known[rel] : null;
            let fst = old ? { size: old.size, mtimeMs: old.mtime } : null;
            if (!fst) { try { fst = await fsp.stat(path.join(dir, name)); } catch { continue; /* vanished */ } }
            const entry = [rel, fst, kind];
            out.push(entry);
            onFile?.(...entry);
        }
        for (const name of listing.subdirs) {
            await walk(path.join(dir, name), depth + 1); // one at a time: MTP handles one request at once
            if (depth === 0) onTop?.(++topDone, topCount);
        }
    }
    await walk(root, 0);
    onTop?.(topCount, topCount);
    return out;
}

/**
 * Copies a file onto a device. Node's copyFile sets the new file's permissions once it's made,
 * and a phone on MTP can't do that (ENOTSUP), so the copy fails and the file is removed. Those
 * devices get the bytes streamed instead; a half-written file is deleted if that fails too.
 */
const NO_NATIVE_COPY = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EXDEV', 'EINVAL']);
async function copyTo(src, dest) {
    try {
        await fsp.copyFile(src, dest);
        return;
    } catch (err) {
        if (!NO_NATIVE_COPY.has(err.code)) throw err;
    }
    try {
        await pipeline(fs.createReadStream(src), fs.createWriteStream(dest));
    } catch (err) {
        await fsp.unlink(dest).catch(() => {});
        throw err;
    }
}

/** Whether a folder's file names include a cover. */
const hasCover = (names) => names.some((n) => /^(cover|folder|front)\.(jpe?g|png|webp|gif)$/i.test(n));

/** What the window calls a device file that isn't in the collection: it never sees the path. */
const fileKey = (where) => `dev-${crypto.createHash('sha1').update(String(where)).digest('hex').slice(0, 20)}`;

/** A song on a device that isn't in the collection, for the window's list. where: what fileKey is made from. */
function strangerSong(where, file, tags) {
    const t = tags || {};
    return {
        id: fileKey(where), title: t.title || path.basename(file, path.extname(file)),
        artist: t.artist || t.albumArtist || '', albumArtist: t.albumArtist || '', album: t.album || '', duration: Number.isFinite(t.duration) ? t.duration : null,
    };
}

async function readTags(file) {
    const mm = await import('music-metadata');
    const { common = {}, format = {} } = await mm.parseFile(file, { duration: false, skipCovers: true });
    const one = (v) => (Array.isArray(v) ? v[0] : v);
    return {
        artist: one(common.artist) || null,
        albumArtist: one(common.albumArtist ?? common.albumartist) || null,
        album: common.album || null,
        title: common.title || null,
        duration: Number.isFinite(format.duration) ? Math.round(format.duration) : null,
    };
}

/**
 * Keeps a device's saved folder listings (see listMedia) right while sync writes to it, so the
 * next quick check doesn't list folders again just because sync added files to them.
 *
 * Only folders whose saved listing was already current before sync touched them are updated;
 * one that changed some other way since the last check is left for the check to list. Folders
 * sync creates are known in full. Call before(relDir) before writing into a folder, added(rel)
 * after each file, and after() at the end to record the folders' new dates.
 */
class FolderUpdates {
    constructor(root, dirs) {
        this.root = root;
        this.dirs = dirs; // { 'rel/dir' or '.': { mtime, subdirs, files } }
        this.current = new Map(); // key -> true if its listing can be kept up to date
    }

    async before(relDir) {
        const parts = relDir && relDir !== '.' ? relDir.split(path.sep) : [];
        let parent = null;
        for (let i = 0; i <= parts.length; i++) {
            const key = i ? parts.slice(0, i).join(path.sep) : '.';
            if (!this.current.has(key)) {
                const st = await fsp.stat(path.join(this.root, i ? key : '')).catch(() => null);
                if (!st) {
                    this.dirs[key] = { v: LISTING_V, mtime: 0, subdirs: [], files: [] }; // sync is about to create it
                    this.current.set(key, true);
                    if (parent && this.current.get(parent)) addOnce(this.dirs[parent].subdirs, parts[i - 1]);
                } else {
                    this.current.set(key, Boolean(this.dirs[key] && this.dirs[key].mtime === st.mtimeMs));
                }
            }
            parent = key;
        }
    }

    added(rel, kind) {
        const key = path.dirname(rel) === '.' ? '.' : path.dirname(rel);
        const name = path.basename(rel);
        if (this.current.get(key) && !name.startsWith('.')) {
            const files = this.dirs[key].files;
            if (!files.some(([n]) => n === name)) files.push([name, kind]);
        }
    }

    async after() {
        for (const [key, ok] of this.current) {
            if (!ok) continue;
            const st = await fsp.stat(path.join(this.root, key === '.' ? '' : key)).catch(() => null);
            if (st) this.dirs[key].mtime = st.mtimeMs;
            else delete this.dirs[key];
        }
    }
}

function addOnce(list, name) {
    if (!name.startsWith('.') && !list.includes(name)) list.push(name);
}

class Devices {
    /**
     * dataDir: where each device's file index is kept (in memory only when omitted).
     * readTags: (absolute path) -> tags; swappable for tests.
     */
    constructor({ state, library, dataDir = null, readTags: rt = readTags }) {
        this.state = state;
        this.library = library;
        this.dataDir = dataDir;
        this.readTags = rt;
        this.indexes = {};
        this.scans = {};
        this.jobs = {}; // slot -> the last copy or delete, so they run one after another
        if (!this.state.data.devices || typeof this.state.data.devices !== 'object') this.state.data.devices = {};
    }

    get(slot) { return SLOTS[slot] ? this.state.data.devices[slot] || null : null; }

    /** The slot's file index { root, files: { rel: { size, mtime, id, tags } } }, reset when the folder changes. */
    index(slot) {
        const d = this.get(slot);
        let ix = this.indexes[slot];
        if (!ix) {
            ix = this.dataDir
                ? new JsonStore(path.join(this.dataDir, 'devices', `${slot}.json`), { root: null, files: {}, dirs: {} })
                : { data: { root: null, files: {}, dirs: {} }, save() {}, flush() {} };
            this.indexes[slot] = ix;
        }
        if (d && ix.data.root !== d.path) { ix.data = { root: d.path, files: {}, dirs: {} }; ix.save(); }
        return ix;
    }

    flush() { for (const ix of Object.values(this.indexes)) ix.flush(); }

    async info(slot) {
        if (!SLOTS[slot]) throw new Error('Unknown device.');
        const d = this.get(slot);
        if (!d) return { slot, configured: false, name: SLOTS[slot] };
        // Connected means the folder is there. Free space is a bonus: a phone on MTP may not
        // report it, and then the last known figures are shown.
        // Asked every few seconds: a blocking check on an MTP or network mount would hold up the
        // whole main process (and with it playback and the window's requests) while the device answers.
        const connected = await fsp.access(d.path).then(() => true, () => false);
        let total = null, free = null;
        if (connected) {
            try {
                const st = await fsp.statfs(d.path);
                if (st.blocks > 0) { total = st.blocks * st.bsize; free = st.bavail * st.bsize; }
            } catch { /* not reported */ }
        }
        if (total != null) d.space = { total, free, at: Date.now() };
        else if (d.space) ({ total, free } = d.space);
        const synced = d.synced.map((id) => this.library.recordFor(id)).filter(Boolean);
        const files = Object.values(this.index(slot).data.files);
        const isPodcast = (r) => r.kind === 'track' && this.library.audioType?.(this.library.pathFor(r.id)) === 'podcasts';
        const bytes = { track: 0, video: 0, book: 0, podcast: 0, picture: 0 };
        for (const r of synced) bytes[isPodcast(r) ? 'podcast' : r.kind] += r.size || 0;
        const pics = Object.values(this.index(slot).data.pics || {});
        return {
            slot, configured: true, connected, name: deviceName(d), path: d.path, total, free,
            wifi: d.wifi || null,
            playlists: this.playlistsOn(slot),
            synced: synced.length, syncedBytes: synced.reduce((t, r) => t + (r.size || 0), 0),
            musicBytes: bytes.track, videoBytes: bytes.video, bookBytes: bytes.book, podcastBytes: bytes.podcast,
            pictureBytes: pics.reduce((t, f) => t + (f.size || 0), 0),
            scanned: Boolean(d.scannedAt), scannedAt: d.scannedAt || null, scanning: Boolean(this.scans[slot]),
            files: files.length, spaceAt: d.space?.at || null,
            // Files whose tags were read and still matched nothing; until then they may yet match.
            unknown: files.filter((f) => !f.id && f.tags !== undefined).length,
        };
    }

    /** Song, video and picture ids on each set-up device: { device: [...], phone: [...] }. */
    syncedMap() {
        const out = {};
        for (const slot of Object.keys(SLOTS)) {
            const d = this.get(slot);
            if (d && Array.isArray(d.synced)) out[slot] = d.synced;
        }
        return out;
    }

    set(slot, folder) {
        if (!SLOTS[slot]) throw new Error('Unknown device.');
        this.state.data.devices[slot] = { name: SLOTS[slot], path: folder, synced: [] };
        this.state.save();
        this.index(slot);
    }

    /**
     * Ties the slot to a phone paired for Wi-Fi sync, so the two are one device. phoneId null
     * keeps them apart (and stops autoLink pairing them again); undefined lets autoLink decide.
     */
    link(slot, phoneId) {
        const d = this.get(slot);
        if (!d) return;
        if (phoneId === undefined) delete d.wifi;
        else d.wifi = phoneId;
        this.state.save();
    }

    /**
     * Links each set-up slot to the paired phone it is, going by the phone's name in the folder's
     * path ("mtp:host=Google_Pixel_7a_…" for a phone called "Pixel 7a"). Drops links to phones that
     * are no longer paired. Returns true when anything changed.
     */
    autoLink(phones) {
        let changed = false;
        const ids = new Set(phones.map((p) => p.id));
        for (const slot of Object.keys(SLOTS)) {
            const d = this.get(slot);
            if (d?.wifi && !ids.has(d.wifi)) { this.link(slot, undefined); changed = true; }
        }
        const taken = () => new Set(Object.keys(SLOTS).map((s) => this.get(s)?.wifi).filter(Boolean));
        for (const slot of Object.keys(SLOTS)) {
            const d = this.get(slot);
            if (!d || d.wifi !== undefined) continue;
            const where = norm(d.path);
            const used = taken();
            const hit = phones.find((p) => !used.has(p.id) && norm(p.name).length >= 3 && where.includes(norm(p.name)));
            if (hit) { this.link(slot, hit.id); changed = true; }
        }
        return changed;
    }

    forget(slot) {
        delete this.state.data.devices[slot];
        this.state.save();
        const ix = this.indexes[slot];
        if (ix) { ix.data = { root: null, files: {}, dirs: {} }; ix.save(); }
    }

    /**
     * Finds what's already on the device. Runs once per slot at a time; a second call
     * joins the running scan. onProgress({ phase: 'files' | 'tags', done, total }).
     * Resolves to { files, matched, unknown } or null when the device isn't there.
     */
    /**
     * full: false (when a device is plugged in) trusts folders whose date hasn't changed; the
     * rescan button asks for a full check, which also catches files edited in place.
     */
    scan(slot, onProgress = () => {}, { full = true } = {}) {
        if (!this.scans[slot]) {
            this.scans[slot] = this.runScan(slot, onProgress, { full }).finally(() => { delete this.scans[slot]; });
        }
        return this.scans[slot];
    }

    async runScan(slot, onProgress, { full = true } = {}) {
        const d = this.get(slot);
        if (!d || !fs.existsSync(d.path)) return null;
        // No waiting for a collection scan: match against what's known now. Songs the collection
        // scan adds later are matched as they arrive (main calls resolve on each library change).
        const ix = this.index(slot);
        const old = ix.data.files;
        const oldPics = ix.data.pics || {};
        // One percentage for both parts (listing, then reading tags of new files), going only up.
        // Later scans count steps: each file looked at is one, each new or changed file one more for
        // its tags, against the last scan's file count. A first scan has no count, so listing fills
        // 0-50% by how many of the folder's top-level folders are done, and tags fill 50-100%.
        const expected = Object.keys(old).length || null;
        let found = 0, fresh = 0, last = 0, topDone = 0, topCount = 1;
        // Folder listings go straight into the saved index as they're read (each is read before
        // it's replaced), and the index is saved every few seconds, so a check cut short by
        // closing the app keeps what it listed and the next one carries on from there.
        const dirs = (ix.data.dirs ||= {});
        const seen = new Set();
        let savedAt = Date.now();
        const onDir = (key) => {
            seen.add(key);
            if (Date.now() - savedAt > INDEX_SAVE_MS) { savedAt = Date.now(); ix.save(); }
        };
        const listingPercent = () => (expected
            ? (found / (Math.max(expected, found) + fresh)) * 100
            : (topDone / topCount) * 50);
        const report = (force) => {
            const t = Date.now();
            if (!force && t - last < 250) return;
            last = t;
            onProgress({ phase: 'files', done: found, found, percent: Math.min(99, Math.floor(listingPercent())) });
        };
        let list = await listMedia(d.path, (rel, st, kind) => {
            if (kind === 'image') return; // pictures aren't part of the count: they have no tags to read
            found++;
            const prev = old[rel];
            if (!(prev && prev.size === st.size && prev.mtime === st.mtimeMs && (prev.id || prev.tags !== undefined))) fresh++;
            report();
        }, (done, count) => { topDone = done; topCount = count; report(true); },
        { quick: !full, cache: dirs, next: dirs, known: { ...oldPics, ...old }, onDir });
        // A phone's folders for the other kinds can be beside the device folder rather than in it.
        const besideDirs = {}; // { '../Pictures': its folder listings }
        const besides = async (kind, want, was) => {
            const home = await phoneFolder(d.path, PHONE_FOLDER[kind].top);
            const homeRel = home && path.relative(d.path, home);
            const found = {};
            if (!home || !isOutside(homeRel)) return found;
            const known = {};
            for (const [rel, f] of Object.entries(was || {})) if (isOutside(rel)) known[path.relative(homeRel, rel)] = f;
            const next = (besideDirs[homeRel] = {});
            for (const [rel, st, k] of await listMedia(home, null, null, { quick: !full, cache: ix.data.besideDirs?.[homeRel], next, known })) {
                if (k === want) found[path.join(homeRel, rel)] = { size: st.size, mtime: st.mtimeMs };
            }
            return found;
        };
        const besidePics = await besides('picture', 'image', oldPics);
        const besideBooks = await besides('book', 'audio', ix.data.books); // books inside the device folder are listed with the songs
        const besidePodcasts = await besides('podcast', 'audio', ix.data.podcasts);
        const besideVideos = await besides('video', 'video', ix.data.videos);
        // Unplugged part-way: the list is incomplete, so keep last time's results rather than
        // dropping everything that wasn't reached.
        if (!fs.existsSync(d.path) || this.get(slot)?.path !== d.path) return null;
        for (const key of Object.keys(dirs)) if (!seen.has(key)) delete dirs[key]; // folders that are gone
        // Pictures are kept apart from songs and videos: they have no tags to read and aren't in the count.
        const pics = {};
        for (const [rel, st, kind] of list) if (kind === 'image') pics[rel] = { size: st.size, mtime: st.mtimeMs };
        ix.data.pics = { ...pics, ...besidePics };
        ix.data.books = besideBooks;
        ix.data.podcasts = besidePodcasts;
        ix.data.videos = besideVideos;
        ix.data.besideDirs = besideDirs;
        delete ix.data.picDirs; // up to 0.1.3 the listings were of Pictures/Metro Player and Audiobooks/Metro Player
        delete ix.data.bookDirs;
        list = list.filter(([, , kind]) => kind !== 'image');
        // Unchanged files keep their tags from last time; everything else starts fresh.
        const files = {};
        for (const [rel, st] of list) {
            const prev = old[rel];
            files[rel] = prev && prev.size === st.size && prev.mtime === st.mtimeMs
                ? prev : { size: st.size, mtime: st.mtimeMs, id: null };
        }
        ix.data.files = files;

        // Checks 1 and 2 first, so the icons appear before the slow part.
        this.resolve(slot);
        for (const [rel, , kind] of list) if (kind === 'video' && !files[rel].id) files[rel].tags = null; // videos have no tags to read
        const todo = list.filter(([rel]) => !files[rel].id && files[rel].tags === undefined);
        let done = 0;
        for (const [rel] of todo) {
            if (!this.get(slot) || this.get(slot).path !== d.path) return null; // forgotten or changed mid-scan
            try { files[rel].tags = await this.readTags(path.join(d.path, rel)); } catch { files[rel].tags = null; }
            done++;
            if (done % 10 === 0 || done === todo.length) {
                const percent = expected
                    ? ((list.length + done) / (list.length + todo.length)) * 100
                    : 50 + (done / todo.length) * 50;
                onProgress({ phase: 'tags', done, total: todo.length, found: list.length, percent: Math.min(99, Math.floor(percent)) });
            }
            if (done % 200 === 0) this.resolve(slot);
        }
        d.scannedAt = Date.now();
        return this.resolve(slot);
    }

    /**
     * Matches every file in the slot's index to the collection and rebuilds its synced list
     * from that, so songs deleted from the device lose their icon. Cheap: no disk reads.
     */
    resolve(slot) {
        const d = this.get(slot);
        if (!d) return null;
        const ix = this.index(slot);
        const { tracks = [], videos = [], pictures = [], books = [], podcasts = [] } = this.library.snapshot();
        // A video's record doesn't have its file name, which is what it's matched by.
        const clips = videos.map((v) => ({ ...v, file: path.basename(this.library.pathFor(v.id, 'video') || '') }));
        const lookup = buildLookup([...tracks, ...clips, ...pictures, ...[...books, ...podcasts].map((r) => this.library.forSync(path.join(r.dir, r.file), { ...r, kind: r.kind === 'podcast' ? 'track' : r.kind }))], d.path);
        const ids = new Set();
        let unknown = 0;
        for (const [rel, f] of Object.entries(ix.data.files)) {
            const rec = matchByFile(lookup, rel, f.size) || matchByTags(lookup, f.tags);
            f.id = rec ? rec.id : null;
            if (rec) ids.add(rec.id);
            else if (f.tags !== undefined) unknown++;
        }
        const matched = ids.size;
        for (const [rel, f] of Object.entries({ ...ix.data.pics, ...ix.data.books, ...ix.data.podcasts, ...ix.data.videos })) {
            f.id = (mediaKind(rel) === 'audio' ? matchByFolder(lookup, rel, f.size) : lookup.byName.get(nameKey(rel, f.size)))?.id || null;
            if (f.id) ids.add(f.id);
        }
        d.synced = [...ids];
        this.state.save();
        ix.save();
        return { files: Object.keys(ix.data.files).length, matched, unknown };
    }

    /**
     * Copies songs, videos, pictures, audiobooks and podcast episodes to the device, then writes each playlist given ([{ id, name, ids }])
     * as a .m3u8 file in Music/Playlists (see playlists.js), listing its songs where they are on
     * the device. Returns { copied, skipped, failed, total, playlists, error }.
     */
    sync(slot, ids, onProgress = () => {}, playlists = []) {
        return this.inTurn(slot, () => this.runSync(slot, ids, onProgress, playlists));
    }

    /** Runs a copy or delete once the slot's earlier ones are over: both rewrite its index and synced list. */
    inTurn(slot, job) {
        const run = (this.jobs[slot] || Promise.resolve()).then(job);
        this.jobs[slot] = run.catch(() => {});
        return run;
    }

    async runSync(slot, ids, onProgress, playlists) {
        const d = this.get(slot);
        if (!d) throw new Error(`Set up ${SLOTS[slot] || 'the device'} first: click its icon and choose a folder.`);
        if (!fs.existsSync(d.path)) throw new Error(`${d.name} isn’t connected. Connect it, or choose its folder again.`);
        if (this.scans[slot]) await this.scans[slot]; // know what's there before copying
        const ix = this.index(slot);
        // Songs already on the device somewhere, even in another folder or format.
        const present = new Map();
        for (const [rel, f] of Object.entries({ ...ix.data.files, ...ix.data.pics, ...ix.data.books, ...ix.data.podcasts, ...ix.data.videos })) if (f.id) present.set(f.id, rel);
        const jobs = ids
            .map((id) => [id, SYNC_KINDS.reduce((p, k) => p || this.library.pathFor(id, k), null), this.library.recordFor(id)])
            .filter(([, p]) => p)
            .map(([id, p, rec]) => [id, p, this.library.forSync ? this.library.forSync(p, rec) : rec]);
        const synced = new Set(d.synced);
        const folders = new FolderUpdates(d.path, (ix.data.dirs ||= {}));
        // A phone's folders for the other kinds: { dir, rel, folders }, with folders only when it's beside the device folder.
        const homes = {};
        for (const kind of Object.keys(PHONE_FOLDER)) {
            const dir = jobs.some(([, , rec]) => rec.kind === kind) ? await phoneFolder(d.path, PHONE_FOLDER[kind].top) : null;
            if (!dir) continue;
            const rel = path.relative(d.path, dir);
            homes[kind] = { dir, rel, folders: isOutside(rel) ? new FolderUpdates(dir, ((ix.data.besideDirs ||= {})[rel] ||= {})) : null };
        }
        const besideList = { picture: 'pics', book: 'books', podcast: 'podcasts', video: 'videos' };
        const covered = new Set(); // folders whose cover has been seen to
        let copied = 0, skipped = 0, failed = 0, error = null;
        for (let i = 0; i < jobs.length; i++) {
            const [id, src, rec] = jobs[i];
            const home = homes[rec.kind];
            const dest = home ? path.join(home.dir, PHONE_FOLDER[rec.kind].rel(rec, src)) : destFor(d.path, rec, src);
            const rel = path.relative(d.path, dest);
            const listing = home?.folders || folders;
            const listed = path.relative(listing.root, dest);
            try {
                const dir = path.dirname(dest);
                let there = present.get(id);
                // A video elsewhere on a phone (Videos, where sync used to put them) isn't one the phone app shows.
                if (there && home && rec.kind === 'video' && path.relative(home.rel, there).startsWith('..')) there = null;
                const st = there ? await fsp.stat(path.join(d.path, there)).catch(() => null) : null;
                if (st) skipped++;
                else {
                    const old = await fsp.stat(dest).catch(() => null);
                    if (old && old.size === rec.size) skipped++;
                    else {
                        await listing.before(path.dirname(listed));
                        await fsp.mkdir(path.dirname(dest), { recursive: true });
                        await copyTo(src, dest);
                        listing.added(listed, rec.kind === 'picture' ? 'image' : rec.kind === 'video' ? 'video' : 'audio');
                        copied++;
                    }
                    const now = await fsp.stat(dest);
                    (rec.kind === 'picture' || home?.folders ? (ix.data[besideList[rec.kind]] ||= {}) : ix.data.files)[rel] = { size: now.size, mtime: now.mtimeMs, id };
                }
                synced.add(id);
                const elsewhere = st && path.dirname(path.join(d.path, there)) !== dir;
                if ((rec.kind === 'book' || rec.kind === 'podcast') && rec.subdir && rec.art && !elsewhere && !covered.has(dir)) {
                    covered.add(dir);
                    // A cover is a bonus: a book without one is still a book.
                    await this.writeCover(ix, d.path, dir, rec.art, listing).catch((err) => console.warn('[devices] cover:', err.code || err.message));
                }
            } catch (err) {
                failed++;
                error = err.code === 'ENOSPC'
                    ? `${d.name} is full. Remove some files from it, then sync again.`
                    : `Some files didn’t copy (${err.code || err.message}).`;
                if (err.code === 'ENOSPC') break;
            }
            onProgress({ done: i + 1, total: jobs.length, id });
        }
        await folders.after();
        for (const h of Object.values(homes)) await h.folders?.after();
        d.synced = [...synced];
        let lists = 0;
        if (playlists.length && error?.startsWith(`${d.name} is full`) !== true) {
            try { lists = await this.writePlaylists(d, ix, playlists); } catch (err) { error ||= `A playlist didn’t copy (${err.code || err.message}).`; }
        }
        this.state.save();
        ix.save();
        return { copied, skipped, failed, total: jobs.length, playlists: lists, error };
    }

    /**
     * Puts a book's or series' cover in its folder on the device as folder.jpg, where players and
     * Android look for one, unless it has one already. The ones sync wrote are remembered in the
     * index (covers: { folder: { file, art } }), to be replaced when the cover changes and to go
     * when the last file beside them does.
     */
    async writeCover(ix, root, dir, art, listing) {
        const src = this.library.artPath(art);
        if (!src) return;
        const covers = (ix.data.covers ||= {});
        const key = path.relative(root, dir), was = covers[key];
        const names = await fsp.readdir(dir);
        const ours = was && names.includes(was.file);
        if (ours ? was.art === art : hasCover(names)) return;
        const file = `folder${path.extname(art)}`;
        const listed = path.relative(listing.root, path.join(dir, file));
        await listing.before(path.dirname(listed));
        if (ours) await fsp.unlink(path.join(dir, was.file)); // over MTP a file can't be overwritten in place
        await copyTo(src, path.join(dir, file));
        listing.added(listed, 'image');
        covers[key] = { file, art };
    }

    /** Removes the cover sync put in a folder once nothing else is left there. */
    async dropCover(ix, root, key) {
        const was = ix.data.covers?.[key];
        if (!was) return;
        const names = await fsp.readdir(path.join(root, key)).catch(() => []);
        if (names.some((n) => n !== was.file)) return;
        delete ix.data.covers[key];
        await fsp.unlink(path.join(root, key, was.file)).catch(() => {});
    }

    /** The device's songs that aren't in the collection. */
    strangers(slot) {
        if (!this.get(slot)) return [];
        return Object.entries(this.index(slot).data.files)
            .filter(([rel, f]) => !f.id && mediaKind(rel) === 'audio')
            .map(([rel, f]) => strangerSong(rel, rel, f.tags));
    }

    /**
     * Deletes songs, audiobook files and episodes from the device for good: every copy of each one there. ids are collection ids,
     * or a stranger's id. Only files the last check listed can be deleted, and never one that is
     * the collection's own (a device folder that overlaps the music folder).
     * Returns { deleted: [ids], failed: [ids], missing: [ids] }; missing ones have no file in this folder.
     */
    remove(slot, ids) {
        return this.inTurn(slot, () => this.runRemove(slot, ids));
    }

    async runRemove(slot, ids) {
        const d = this.get(slot);
        if (!d || !(await fsp.access(d.path).then(() => true, () => false))) throw new Error('The device isn’t connected.');
        if (this.scans[slot]) await this.scans[slot].catch(() => {});
        const want = new Set(ids);
        const found = new Map(); // id -> its files
        const ix = this.index(slot);
        for (const [rel, f] of Object.entries({ ...ix.data.books, ...ix.data.podcasts, ...ix.data.files })) {
            if (mediaKind(rel) !== 'audio') continue;
            const id = f.id || fileKey(rel);
            if (want.has(id)) found.set(id, [...(found.get(id) || []), rel]);
        }
        const deleted = [], failed = [], gone = [];
        for (const [id, rels] of found) {
            const own = this.library.pathFor(id, 'track');
            const ownReal = own && await fsp.realpath(own).catch(() => own);
            const isOwn = async (file) => {
                const real = await fsp.realpath(file);
                return real === ownReal || Boolean(this.library.recordFor(idFor(file)) || this.library.recordFor(idFor(real)));
            };
            let ok = true;
            for (const rel of rels) {
                const file = path.join(d.path, rel);
                try {
                    if (await isOwn(file)) throw new Error('in the collection');
                    await fsp.unlink(file);
                } catch (err) {
                    if (err.code !== 'ENOENT') { ok = false; continue; }
                }
                gone.push(rel);
            }
            (ok ? deleted : failed).push(id);
        }
        for (const dir of new Set(gone.map((rel) => path.dirname(rel)))) {
            await this.dropCover(ix, d.path, dir);
            await this.dropEmpty(d.path, dir);
        }
        // A check that began meanwhile may have listed them before they went.
        if (this.scans[slot]) await this.scans[slot].catch(() => {});
        this.dropFiles(slot, (rel) => gone.includes(rel));
        return { deleted, failed, missing: ids.filter((id) => !found.has(id)) };
    }

    /** Removes an artist, album or book folder left empty, and the one above it if it's empty too. The device folder, its Music folder and a phone's Audiobooks and Podcasts folders stay. */
    async dropEmpty(root, relDir) {
        const top = ['music', 'audiobooks', 'podcasts'].includes(path.basename(root).toLowerCase()); // then the artists or books are the top folders
        for (let dir = relDir; dir !== '.' && (top || path.dirname(dir) !== '.'); dir = path.dirname(dir)) {
            if (['..', 'audiobooks', 'podcasts', 'metro player'].includes(path.basename(dir).toLowerCase())) return; // sync looks for these
            const abs = path.join(root, dir);
            try {
                if ((await fsp.readdir(abs)).length) return;
                await fsp.rmdir(abs);
            } catch { return; }
        }
    }

    /** Takes files out of the slot's index (gone(rel, file) says which) and brings its synced list up to date. */
    dropFiles(slot, gone) {
        if (!this.get(slot)) return;
        const { files, books = {}, podcasts = {} } = this.index(slot).data;
        let n = 0;
        for (const list of [files, books, podcasts]) for (const [rel, f] of Object.entries(list)) if (gone(rel, f)) { delete list[rel]; n++; }
        if (n) this.resolve(slot);
    }

    /**
     * Writes playlists into the device's playlist folder. A playlist synced before under another
     * name has its old file removed, so a rename doesn't leave two. Songs that aren't on the
     * device are left out. Remembered in d.playlists { id: { name, file, at, ids } }. Returns how many.
     */
    async writePlaylists(d, ix, playlists) {
        const where = new Map();
        for (const [rel, f] of Object.entries(ix.data.files)) if (f.id && !where.has(f.id)) where.set(f.id, rel);
        const dirRel = playlistDirRel(d.path);
        await fsp.mkdir(path.join(d.path, dirRel), { recursive: true });
        d.playlists ||= {};
        const taken = new Set(Object.entries(d.playlists).map(([, v]) => v.file.toLowerCase()));
        let n = 0;
        for (const p of playlists) {
            const old = d.playlists[p.id];
            if (old) taken.delete(old.file.toLowerCase());
            let file = playlistFileName(p.name);
            if (taken.has(file.toLowerCase())) file = file.replace(/\.m3u8$/, ` (${p.id.slice(-4)}).m3u8`);
            const entries = [], ids = [];
            for (const id of p.ids) {
                const rel = where.get(id), rec = this.library.recordFor(id);
                if (!rel || !rec) continue;
                entries.push({ path: relFrom(dirRel, rel), duration: rec.duration, artist: rec.artist, title: rec.title });
                ids.push(id);
            }
            const dest = path.join(d.path, dirRel, file);
            // A phone over MTP can't overwrite a file in place, so the old one goes first.
            if (old) await fsp.unlink(path.join(d.path, dirRel, old.file)).catch(() => {});
            await fsp.unlink(dest).catch(() => {});
            await fsp.writeFile(dest, buildM3u8(p, entries), 'utf8');
            d.playlists[p.id] = { name: p.name, file, at: Date.now(), ids };
            taken.add(file.toLowerCase());
            n++;
        }
        return n;
    }

    /** The playlists synced to a device with their songs: [{ id, name, ids }]; ids is null for ones synced before they were kept. */
    playlistSongs(slot) {
        return Object.entries(this.get(slot)?.playlists || {}).map(([id, v]) => ({ id, name: v.name, ids: v.ids || null }));
    }

    /** The playlists synced to a device: [{ id, name }]. */
    playlistsOn(slot) {
        const d = this.get(slot);
        return Object.entries(d?.playlists || {}).map(([id, v]) => ({ id, name: v.name }));
    }
}

module.exports = { Devices, SYNC_KINDS, destFor, destRel, SLOTS, norm, deviceName, matchFiles, buildLookup, matchByFile, matchByTags, listMedia, fileKey, strangerSong };
