// Metro Player renderer entry: chrome, navigation, menus, sync and boot.
import { $, $$, esc, fmt, plural, setP, shuffle, rng, bytes, dateLabel } from './util.js';
import { I } from './icons.js';
import { M, get, artFor, itemsOf, djMix, buildLibrary, mergeLibrary, sentSnapshot, hasRecords, keptLibrary, useKept, buildPodcasts, findPlaylist, FAVORITES, bookPlace, markPlayed, episodeFile } from './model.js';
import { S, store, place, freshNav, persist, saveSettings, normalizeStats, noteRecent } from './state.js';
import { quickplayClick, quickplayKey } from './quickplay.js';
import { ZI, EQ_FRAMES, eqBars, volumeLabel } from './transport.js';
import * as player from './player.js';
import { P, cur } from './player.js';
import { LISTS, ACCENTS, renderView, markPlaying, markChapter, heart, onDevice, dlCell, fillAlbums, fillSongs, fillGenres, fillPlaylist, sortPlaylist, inSongOrder, fillDeviceRows, fillWireless, fillUpdate, scanInfo, setSongWidth, setPlaylistsWidth, accentId, paintDevPic, refreshView, shownRef } from './views.js';
import { updateNP, renderMix, buildMosaic } from './nowplaying.js';
import { startAurora } from './aurora.js';
import { codeKey, keptPointer, readKept, writeKept } from './libcache.js';
import { drawArt, paintPreview, fillsWindow } from './bgart.js';
import { deviceIcon } from './phoneart.js';
import { drawFooterIcon } from './footericons.js';
import { USB_SLOTS, buildDevices, devOf, connOf } from './devlist.js';
import {
    initPlaylists, addToPlaylist, removeAt, moveTo, removeDuplicates, playlistsOf, openNameDialog, renamePlaylist, openChooseDialog, openSequenceDialog,
    openDeleteDialog, openDeviceDeleteDialog, closeDialog, closePlPop, updatePlaylistIcon, dialogOpen,
} from './playlists.js';
import { selectRow, selectAll, clearSelection, inSelection, refOf, placesOf, placesToRemove, selectedIn } from './select.js';

const metro = window.metro;
const slotName = (key) => devOf(key)?.name || 'device';
const SUBS = { quickplay: [], collection: ['music', 'videos', 'pictures', 'audiobooks', 'podcasts'], device: ['summary', 'music', 'videos', 'audiobooks', 'podcasts'], social: [], settings: ['software', 'device'], search: [] };
const nav = [];

// ─── status line (bottom-left, under the sync icons) ───────────────────────
let statusTimer = null;
function idleStatus() { return S.scanning && S.scanText ? S.scanText : ''; }
/** "43%" for a running job: rounded down and held at 99 until it really finishes. */
const pct = (done, total) => `${Math.min(99, Math.floor(((done || 0) / total) * 100))}%`;

function status(text, { hold = 6000 } = {}) {
    clearTimeout(statusTimer);
    $('#syncStatus').textContent = text;
    $('#syncStatus').title = text;
    if (hold) statusTimer = setTimeout(() => { $('#syncStatus').textContent = idleStatus(); $('#syncStatus').title = ''; }, hold);
}

// ─── navigation ─────────────────────────────────────────────────────────────
const snap = () => ({ pivot: S.pivot, sub: S.sub, artist: S.artist, album: S.album, np: S.np, npMode: S.npMode, search: S.search, spane: S.spane, mview: S.mview, genre: S.genre, playlist: S.playlist, dev: S.dev, dnav: { ...S.dnav } });

function go(changes) {
    nav.push(snap());
    Object.assign(S, changes);
    render();
}

function back() {
    if (!$('#lightbox').hidden) return closeLightbox();
    if (!nav.length) { if (S.np) { S.np = false; showNP(); renderChrome(); } return; }
    const s = nav.pop();
    const npOnly = ['pivot', 'sub', 'search', 'spane', 'mview', 'dev'].every((k) => s[k] === S[k]) && s.dnav.mview === S.dnav.mview;
    Object.assign(S, s);
    $('#search').value = S.search;
    if (npOnly) { showNP(); renderChrome(); } else render();
}

function renderChrome() {
    $$('[data-pivot]').forEach((b) => {
        const on = b.dataset.pivot === S.pivot;
        b.classList.toggle('on', on);
        if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    renderDrops();
    renderSubs();
    $('#back').disabled = !nav.length && !S.np;
}

/**
 * The sub menu under the pivots. Rebuilt only when the pivot (or the search) changes; a new pivot's
 * subs are revealed by a fade that sweeps across the row at a steady speed (.enter in app.css):
 * each one's delay comes from how far along the row it sits, not its place in the list, so long
 * and short names join one even wave. Picking a sub only moves the highlight.
 */
const SUB_WAVE_MS_PER_PX = 0.8;
let subsFor = null, subsPivot = null;
function renderSubs() {
    const host = $('#subpivots');
    const key = S.pivot === 'search' ? `search:${S.search}` : S.pivot;
    if (key === subsFor) {
        host.querySelectorAll('[data-sub]').forEach((b) => b.classList.toggle('on', b.dataset.sub === S.sub));
        return;
    }
    const enter = subsPivot !== S.pivot;
    host.classList.toggle('enter', enter);
    subsFor = key;
    subsPivot = S.pivot;
    host.innerHTML = S.pivot === 'search'
        ? `<span class="sub on">results for “${esc(S.search)}”</span>`
        : (SUBS[S.pivot] || []).map((s) => `<button class="sub${s === S.sub ? ' on' : ''}" data-sub="${s}">${s}</button>`).join('');
    if (!enter) return;
    const x0 = host.firstElementChild?.offsetLeft || 0;
    for (const b of host.children) b.style.setProperty('--d', `${Math.round((b.offsetLeft - x0) * SUB_WAVE_MS_PER_PX)}ms`);
}

/** True when settings is showing this pivot and category. */
const inSettings = (sub, pane) => S.pivot === 'settings' && !S.np && S.sub === sub && S.spane === pane;

/** The settings the settings page changes (volume and sort orders aren't undone by CANCEL). */
const SETTING_KEYS = ['accent', 'ribbons', 'theme', 'bgArt', 'djRelated', 'resumePodcasts', 'watch', 'startView', 'playSounds', 'miniOnTop'];

/** OK keeps the settings as they are now; CANCEL puts back the ones from when settings opened. Both leave settings. */
async function leaveSettings(keep) {
    const was = S.settingsWas;
    S.settingsWas = null;
    if (!keep && was) {
        const patch = {};
        for (const k of SETTING_KEYS) if (was[k] !== store.settings[k]) patch[k] = was[k];
        if (Object.keys(patch).length) {
            await saveSettings(patch);
            applyAccent();
            setTimeout(drawRibbons, 50);
        }
    }
    while (S.pivot === 'settings' && nav.length) back();
    if (S.pivot === 'settings') go({ pivot: 'quickplay', sub: '', search: '', np: false });
}

function render() {
    if (S.pivot !== 'settings') S.settingsWas = null;
    renderChrome();
    renderView();
    showNP();
}

// ─── now playing ────────────────────────────────────────────────────────────
function openNP(mode = 'mosaic') {
    if (S.np && S.npMode === mode) return;
    nav.push(snap());
    S.np = true;
    S.npMode = mode;
    showNP();
    renderChrome();
}

function showNP() {
    $('#np').hidden = !S.np;
    $('#bar').classList.toggle('dark', S.np);
    updateZuneTransport();
    if (!S.np) return;
    $$('[data-npmode]').forEach((b) => b.classList.toggle('on', b.dataset.npmode === S.npMode));
    $('#np').classList.toggle('mixmode', S.npMode === 'mix');
    $('#npDj').textContent = P.dj ? `smart dj: ${P.dj}` : '';
    $('#mix').hidden = S.npMode !== 'mix';
    updateNP();
    if (S.npMode === 'mix') {
        if (!S.mixFocus || !get(S.mixFocus)) S.mixFocus = cur()?.artist?.id || M.artists[0]?.id || null;
        renderMix();
    }
}

// ─── playback helpers ───────────────────────────────────────────────────────
function smartDJ(ar) {
    if (!ar) return;
    const mix = djMix(ar, { withRelated: store.settings.djRelated, ok: (s) => (store.ratings[s.id] || 0) >= 0 });
    if (!mix.length) { status('Smart DJ found nothing to play for this artist.'); return; }
    player.play(mix, 0, { dj: ar.name });
    openNP('mosaic');
}

/** Plays a book from where it was left, or from the start. */
function playBook(b) {
    if (!b?.parts.length) return;
    const { i, t } = bookPlace(b);
    player.play(b.parts, i, { at: t });
}

/** Plays a book from its kth chapter. */
function playChapter(b, k) {
    const c = b?.chapters[k];
    if (c) player.play(b.parts, b.parts.indexOf(c.part), { at: c.start });
}

function playRef(ref) {
    const kind = ref.slice(0, ref.indexOf(':'));
    if (kind === 'playlist') { const l = itemsOf(ref); if (l.length) { player.play(l); noteRecent(ref); } else status('This playlist is empty.'); return; }
    if (kind === 'songs') { const l = itemsOf(ref); if (l.length) player.play(l); return; }
    const o = get(ref.slice(ref.indexOf(':') + 1));
    if (!o) return;
    if (kind === 'dj') return smartDJ(o);
    if (kind === 'podcast') return player.play(o.eps.filter((e) => !e.played).reverse());
    if (kind === 'book') return playBook(o);
    player.play(itemsOf(ref));
    if (kind === 'artist' || kind === 'genre') noteRecent(ref);
    if (kind === 'video') openNP('mosaic');
}

function playFromRow(row) {
    const ref = row.dataset.ref;
    const id = ref.slice(ref.indexOf(':') + 1);
    const host = row.closest('[data-list]');
    const list = host && LISTS[host.dataset.list] ? LISTS[host.dataset.list] : itemsOf(ref);
    const at = row.dataset.pidx !== undefined ? [...host.querySelectorAll('.row')].indexOf(row) : list.findIndex((x) => x.id === id);
    player.play(list, Math.max(0, at));
}

function activate(el) {
    const ref = el.dataset.ref;
    if (!ref) return;
    if (el.classList.contains('row')) return playFromRow(el);
    if (ref.startsWith('video:')) {
        const list = LISTS.videos || M.videos;
        const i = list.findIndex((v) => `video:${v.id}` === ref);
        player.play(list.slice(i, i + 1));
        openNP('mosaic');
        return;
    }
    playRef(shownRef(ref));
}

// ─── transport ──────────────────────────────────────────────────────────────
function updateTransport() {
    const c = cur();
    const title = c ? c.title : 'nothing playing';
    const sub = c ? [c.who, c.from].filter(Boolean).join('  ·  ') : 'double-click a song to play it';
    $('#curTitle').textContent = title; $('#curSub').textContent = sub;
    $('#miniTitle').textContent = title; $('#miniSub').textContent = c ? c.who : '';
    const art = c ? artFor(c) : '';
    $('#curImg').hidden = !art;
    if (art) { $('#curImg').src = art; $('#miniImg').src = art; } else $('#miniImg').removeAttribute('src');
    $$('[data-act="play"]').forEach((b) => {
        const zune = b.classList.contains('zt-btn');
        b.innerHTML = P.playing ? (zune ? ZI.pause : I.pause) : (zune ? ZI.play : I.play);
        b.setAttribute('aria-label', P.playing ? 'Pause' : 'Play');
        b.title = P.playing ? 'Pause' : 'Play';
    });
    updateZuneTransport();
    document.title = c ? `${c.title} - ${c.who} - Metro Player` : 'Metro Player';
    updateProgress();
}

/**
 * The Zune toggles, volume readout and the right-hand group (the level meter, or full screen and
 * leave in now playing). Labels are Zune's (string table 42003-42033).
 */
function updateZuneTransport() {
    const tog = (el, on, onLabel, offLabel) => {
        el.setAttribute('aria-pressed', on);
        el.setAttribute('aria-label', on ? onLabel : offLabel);
        el.title = on ? onLabel : offLabel;
    };
    tog($('#shuffleBtn'), P.shuffle, 'Turn shuffle off', 'Turn shuffle on');
    tog($('#repeatBtn'), P.repeat, 'Turn repeat off', 'Turn repeat on');
    const muted = P.muted || !store.settings.volume;
    $('#muteBtn').innerHTML = muted ? ZI.muted : ZI.sound;
    tog($('#muteBtn'), muted, 'Sound', 'Mute');
    const v = store.settings.volume ?? 70;
    $('#volLabel').textContent = volumeLabel(v, muted);
    $('#volValue').textContent = String(Math.round(v));
    const empty = !P.queue.length;
    $$('.zt [data-hold]').forEach((b) => { b.disabled = empty; });
    $('#listBtn').hidden = !S.np;
    tog($('#listBtn'), !S.npListHidden, 'Playing list', 'Playing list');
    $('#eqBtn').hidden = S.np;
    $('#fsBtn').hidden = !S.np;
    $('#npExit').hidden = !S.np;
    $('#fsBtn').innerHTML = document.fullscreenElement ? ZI.unfullscreen : ZI.fullscreen;
    eqRun(P.playing && !S.np);
}

// The now playing button's level meter runs through Zune's ten frames while something plays.
let eqTimer = 0, eqFrame = 0;
function eqRun(on) {
    const g = $('#eqBtn .glyph');
    $('#eqBtn').classList.toggle('playing', on);
    if (!on || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        clearInterval(eqTimer); eqTimer = 0;
        if (g && !on) $('#eqBtn').innerHTML = ZI.eq;
        return;
    }
    if (eqTimer) return;
    eqTimer = setInterval(() => {
        const glyph = $('#eqBtn .glyph');
        if (glyph) glyph.innerHTML = eqBars(EQ_FRAMES[eqFrame = (eqFrame + 1) % EQ_FRAMES.length]);
    }, 100);
}
document.addEventListener('fullscreenchange', () => updateZuneTransport());

// Back and forward: a click skips; held down they scan through the song (PressAndHoldIconButton).
let holdTimer = 0, holdScan = 0;
const stopHold = () => { clearTimeout(holdTimer); clearInterval(holdScan); holdTimer = holdScan = 0; };
document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest?.('.zt [data-hold]');
    if (!b || b.disabled || e.button !== 0) return;
    const dir = Number(b.dataset.hold);
    delete b.dataset.held;
    stopHold();
    holdTimer = setTimeout(() => {
        b.dataset.held = '1';
        holdScan = setInterval(() => { if (P.len || cur()?.len) player.seek(Math.max(0, P.pos + dir * 2)); }, 200);
    }, 500);
});
['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => document.addEventListener(ev, stopHold, true));

let seeking = false;
function updateProgress() {
    const len = P.len || cur()?.len || 0;
    const f = len ? P.pos / len : 0;
    $('#tPos').textContent = fmt(P.pos);
    $('#tLen').textContent = fmt(len);
    const sk = $('#seek');
    if (!seeking) sk.value = Math.round(f * 1000);
    setP(sk, seeking ? sk.value / 1000 : f);
    $('#miniFill').style.width = `${f * 100}%`;
}

player.on('track', () => {
    updateTransport();
    markPlaying();
    markChapter();
    if (S.np) showNP();
    if (cur()?.kind === 'video' && !S.np) openNP('mosaic');
});
player.on('state', () => { updateTransport(); $('#npList').classList.toggle('paused', !P.playing); });
player.on('time', () => { updateProgress(); markChapter(); });
// A book finished or moved on to its next part: its place and "left" change.
player.on('book', () => { if (['collection', 'device'].includes(S.pivot) && S.sub === 'audiobooks') refreshView(); });
player.on('queue', () => { if (S.np && S.npMode === 'mosaic') updateNP(); });
player.on('error', (c) => status(`Can’t play “${c?.title}”. The file may be missing or in a format Metro Player can’t read.`, { hold: 10000 }));
player.on('played', (e) => { document.querySelector(`[data-ref="episode:${e.id}"] .dot`)?.remove(); });
player.on('empty', () => {
    const list = LISTS.songs?.length ? LISTS.songs : M.songs;
    if (list.length) player.play(list); else status('Add music to your collection first.');
});

// ─── ratings, pins ──────────────────────────────────────────────────────────
function setRating(id, value) {
    store.ratings[id] = value;
    if (!value) delete store.ratings[id];
    persist('ratings');
    $$(`[data-heart="${CSS.escape(id)}"]`).forEach((el) => { el.outerHTML = heart(id); });
    // An open favorites playlist follows the hearts.
    if (S.playlist === FAVORITES && inPlaylists() && !S.np) fillPlaylist();
}

// ─── playlists (the rest is in playlists.js) ────────────────────────────────
/** The device page's music, where rows, albums and playlists stand for what's on that device. */
const inDeviceMusic = () => S.pivot === 'device' && S.sub === 'music';
const inDeviceBooks = () => S.pivot === 'device' && S.sub === 'audiobooks';
const inDevicePods = () => S.pivot === 'device' && S.sub === 'podcasts';
const inPlaylists = () => S.pivot === 'collection' && S.sub === 'music' && S.mview === 'playlists' && !S.search;

/** Shows a playlist (or the playlists, for null) in collection › music › playlists. */
function showPlaylist(id) {
    if (id) S.playlist = id;
    if (inPlaylists() && !S.np) return renderView();
    $('#search').value = '';
    go({ pivot: 'collection', sub: 'music', mview: 'playlists', search: '', np: false });
}

/** Zune's "View in collection": the song's artist and album in the artists view. */
function viewInCollection(song) {
    $('#search').value = '';
    go({ pivot: 'collection', sub: 'music', mview: 'artists', artist: song.artist.id, album: song.album.id, search: '', np: false });
}

// ─── sync and burn ──────────────────────────────────────────────────────────
function updateBadges() {
    const disc = $('[data-drop="disc"]');
    const b = disc.querySelector('.badge');
    b.hidden = !store.burn.length;
    b.textContent = store.burn.length;
    drawFooterIcon(disc, 'disc', store.burn.length > 0); // filled while the burn list has songs
}

/** A player's or phone's icon, drawn in phoneart.js. */
function drawDeviceIcon(el, kind, live) {
    for (const state of ['default', 'hover', 'click', 'drag', 'sync']) {
        el.style.setProperty(`--z-${state}`, deviceIcon({ kind, live, state, dark: false }));
        el.style.setProperty(`--z-${state}-dark`, deviceIcon({ kind, live, state, dark: true }));
    }
}

/** Notes how far a sync to a device is (null: it's over) and shows it on the device's picture. */
function noteSync(key, s) {
    if (s) S.syncs[key] = s;
    else delete S.syncs[key];
    paintDevPic();
}

/**
 * Copies songs, videos, pictures, audiobooks and episodes to a device: over USB when its folder is there, else into its
 * Wi-Fi queue when it's a paired phone. Episodes that aren't downloaded yet are first. key: a device key (see devlist.js).
 */
async function syncTo(key, items, playlists = []) {
    const ids = items.filter((i) => ['song', 'video', 'picture', 'part'].includes(i.kind)).map((i) => i.id);
    const eps = items.filter((i) => i.kind === 'episode' && !i.video);
    if (!ids.length && !eps.length && !playlists.length) { status('Only songs, videos, pictures, audiobooks and podcasts can be synced.'); return; }
    if (!devOf(key)) return openDevice(key);
    if (eps.length) {
        const files = (await Promise.all(eps.map((e) => episodeFile(e) || download(e)))).filter(Boolean);
        if (!files.length) return; // download() said why
        ids.push(...files);
    }
    const d = devOf(key);
    if (!d) return;
    if (d.wifi && !d.usb?.connected) return queueToPhone(d, ids, playlists);
    const slot = d.usb.slot;
    syncing.add(key);
    if (ids.length) noteSync(slot, { done: 0, total: ids.length, id: ids[0] });
    renderDrops();
    status(`syncing to ${d.name}…`, { hold: 0 });
    const r = await metro.sync(slot, ids, playlists);
    syncing.delete(key);
    noteSync(slot, null);
    renderDrops();
    if (!r.ok) { status(r.error, { hold: 10000 }); return; }
    const extra = r.skipped ? `, ${r.skipped} already there` : '';
    status(r.error || `sync complete  ·  ${plural(r.copied, 'file')} copied${extra}`, { hold: 9000 });
    if (!r.error) sound('sync');
    loadDevices();
}

/** Saves an episode as a file. Resolves to its id in the collection, or null when it didn't work out. */
async function download(e) {
    const r = await metro.downloadEpisode(e.pod.id, e.id);
    if (r.ok) return r.id;
    if (!r.canceled) status(r.error, { hold: 10000 });
    return null;
}

const paintDownload = (id) => $$(`[data-dl="${CSS.escape(id)}"]`).forEach((el) => {
    const e = get(id), held = document.activeElement === el;
    if (e) el.outerHTML = dlCell(e);
    if (held) $(`button[data-dl="${CSS.escape(id)}"]`)?.focus({ focusVisible: false });
});
metro.on('podcast:progress', (p) => {
    if (p.finished) delete S.downloads[p.id];
    else S.downloads[p.id] = { done: p.done, total: p.total };
    paintDownload(p.id);
});
metro.on('libraries:changed', (lib) => {
    store.libraries = lib;
    if (inSettings('software', 'collection')) refreshView();
});

/** Asks, then deletes an episode from the device being shown. */
function deleteEpisodeFromDevice(e) {
    const d = devOf(S.dev), id = e && episodeFile(e);
    if (!d || !connOf(d) || !S.synced[id]?.includes(d.key)) return;
    openDeviceDeleteDialog(`"${e.title}"`, d.name, async () => {
        status(`Deleting from ${d.name}…`, { hold: 0 });
        const r = await metro.deleteFromDevice(d.key, [id]);
        status(!r.ok ? r.error : r.failed ? `${e.title} couldn’t be deleted` : `${e.title} deleted from ${d.name}`, { hold: 9000 });
    });
}

/** Asks, then deletes songs from the device being shown. */
function deleteFromDevice(songs) {
    const d = devOf(S.dev), ids = [...new Set(songs)]; // a playlist can have a song twice
    if (!d || !ids.length || !connOf(d)) return;
    const one = ids.length === 1 && LISTS.device.find((s) => s.id === ids[0]);
    openDeviceDeleteDialog(one ? `"${one.title}"` : plural(ids.length, 'song'), d.name, async () => {
        status(`Deleting from ${d.name}…`, { hold: 0 });
        const r = await metro.deleteFromDevice(d.key, ids);
        const parts = r.ok ? [r.deleted && `${plural(r.deleted, 'song')} deleted from ${d.name}`, r.failed && `${plural(r.failed, 'song')} couldn’t be deleted`] : [r.error];
        status(parts.filter(Boolean).join('  ·  '), { hold: 9000 });
    });
}

/** Asks, then deletes an audiobook from the device being shown. */
function deleteBookFromDevice(b) {
    const d = devOf(S.dev), ids = b?.parts.map((p) => p.id).filter((id) => S.synced[id]?.includes(d?.key));
    if (!ids?.length || !connOf(d)) return;
    openDeviceDeleteDialog(`"${b.title}"`, d.name, async () => {
        status(`Deleting from ${d.name}…`, { hold: 0 });
        const r = await metro.deleteFromDevice(d.key, ids);
        status(!r.ok ? r.error : r.failed ? `${plural(r.failed, 'file')} of ${b.title} couldn’t be deleted` : `${b.title} deleted from ${d.name}`, { hold: 9000 });
    });
}
metro.on('device:asking', (p) => status(`Confirm on ${p.name}`, { hold: 0 }));

const syncing = new Set(); // device keys a USB sync is running to

/** Short chimes, made here, when settings › general › Play sounds is on. Notes are [Hz, start in seconds]. */
const SOUNDS = { sync: [[587.33, 0], [880, .13], [1174.66, .26]] };
let chimes = null;
function sound(name) {
    if (!store.settings.playSounds || !SOUNDS[name]) return;
    chimes ||= new AudioContext();
    chimes.resume().catch(() => {});
    for (const [hz, at] of SOUNDS[name]) {
        const t = chimes.currentTime + .03 + at, osc = chimes.createOscillator(), gain = chimes.createGain();
        osc.type = 'triangle';
        osc.frequency.value = hz;
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(.16, t + .012);
        gain.gain.exponentialRampToValueAtTime(.0001, t + .7);
        osc.connect(gain).connect(chimes.destination);
        osc.start(t);
        osc.stop(t + .72);
    }
}

/** Rebuild S.synced from { key: [ids] } and refresh any visible device cells. */
function setSynced(map) {
    const next = {};
    for (const [slot, ids] of Object.entries(map || {})) for (const id of ids || []) (next[id] ||= []).push(slot);
    S.synced = next;
    $$('[data-ondev]').forEach((el) => { el.outerHTML = onDevice(el.dataset.ondev); });
}
metro.on('device:synced', (map) => {
    setSynced(map);
    loadDevices();
    if (S.pivot === 'device' && S.sub !== 'summary' && !S.np && !dragging) refreshView();
});

/**
 * Reads every device's state, redraws the icons (and the device page when it's showing), and
 * scans a USB device when it appears (at start-up too) to see what's on it. Polled, since
 * plugging in sends no event.
 */
const usbInfo = {};
// What the device page shows, leaving out the times that change on every read.
const devSig = () => JSON.stringify(S.devs, (k, v) => (k === 'spaceAt' || k === 'lastSeen' ? undefined : v));
let wlInfo = null;
const wasLive = {};
let loading = null;
function loadDevices(wl) {
    if (wl) wlInfo = wl;
    if (loading) return loading.then(() => loadDevices());
    loading = (async () => {
        for (const slot of USB_SLOTS) usbInfo[slot] = await metro.deviceInfo(slot).catch(() => usbInfo[slot] || null);
        if (!wlInfo) wlInfo = await metro.wirelessInfo().catch(() => null);
        const before = devSig();
        buildDevices(usbInfo, wlInfo);
        renderDrops();
        if (devSig() !== before) {
            renderChrome();
            if (S.pivot === 'device' && S.sub === 'summary' && !S.np && !dragging) renderView();
            if (inSettings('device', 'sync')) fillDeviceRows();
        }
        for (const slot of USB_SLOTS) {
            const live = Boolean(usbInfo[slot]?.configured && usbInfo[slot].connected);
            if (live && !wasLive[slot]) metro.scanDevice(slot);
            wasLive[slot] = live;
        }
    })().finally(() => { loading = null; });
    return loading;
}
// Not while the window is minimised or hidden; it looks again as soon as it's shown.
setInterval(() => { if (!document.hidden) loadDevices(); }, 4000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadDevices(); });

// While a device scan runs, its progress has the status line; the collection scan's waits.
const deviceScanning = new Set();
const scanPct = {}; // highest percentage shown so far for each running device scan
metro.on('device:scan', (p) => {
    if (p.finished) { deviceScanning.delete(p.slot); delete scanPct[p.slot]; }
    else deviceScanning.add(p.slot);
    if (p.finished) {
        if (p.files == null) return;
        status(idleStatus(), { hold: 0 }); // clear "Checking device… 99%"
        loadDevices();
        return;
    }
    // One figure for the whole check (listing files, then reading tags of new ones), worked out
    // in devices.js. Held so it never goes down if the total grows as new files turn up.
    scanPct[p.slot] = Math.max(scanPct[p.slot] || 0, p.percent || 0);
    status(`Checking device… ${scanPct[p.slot]}%`, { hold: 0 });
    const live = document.querySelector(`[data-scanpct="${p.slot}"]`);
    if (live) live.textContent = `checking ${scanPct[p.slot]}%`;
});
metro.on('device:progress', (p) => {
    if (!S.syncs[p.slot]) return; // the last one can arrive after the sync's own answer
    noteSync(p.slot, { done: p.done, total: p.total, id: p.id });
    const text = `${p.done} of ${p.total}`;
    status(`Syncing to device… ${pct(p.done, p.total)}  ·  ${text}`, { hold: 0 });
    const live = document.querySelector(`[data-scanpct="${p.slot}"]`);
    if (live) live.textContent = `syncing ${text}`;
});
function addToBurn(items) {
    const songs = items.filter((i) => i.kind === 'song');
    if (!songs.length) { status('Only songs can go on the burn list.'); return; }
    const have = new Set(store.burn);
    const fresh = songs.filter((s) => !have.has(s.id));
    store.burn.push(...fresh.map((s) => s.id));
    persist('burn');
    updateBadges();
    status(fresh.length ? `${plural(fresh.length, 'song')} added to the burn list` : 'Already on the burn list');
}

/** Wi-Fi: what's dropped waits in the phone's queue until Metro Player on the phone fetches it. */
async function queueToPhone(d, ids, playlists = []) {
    const r = await metro.queueToPhone(d.wifi.id, ids, playlists);
    if (!r.ok) { status(r.error, { hold: 10000 }); return; }
    const parts = [r.queued && plural(r.queued, 'file'), r.lists && plural(r.lists, 'playlist')].filter(Boolean);
    const what = parts.length ? `${parts.join(' and ')} queued for ${d.name}` : `Already queued for ${d.name}`;
    status(r.connected ? `${what}  ·  syncing over Wi-Fi` : what, { hold: 9000 });
}

/**
 * One icon in the bottom-left corner for each device, before the disc, however it's connected.
 * Lit while connected, glowing while files go across; the badge counts what's waiting for Wi-Fi.
 * With no device set up there's one blank device icon, which opens the device page.
 */
function renderDrops() {
    const disc = $('[data-drop="disc"]');
    const devs = S.devs.length ? S.devs : [{ key: 'device', kind: 'device', name: 'device' }];
    const keys = new Set(devs.map((d) => d.key));
    $$('.sync-icons [data-drop]').forEach((el) => { if (el !== disc && el.dataset.drop !== 'playlist' && !keys.has(el.dataset.drop)) el.remove(); });
    for (const d of devs) {
        let el = $(`.sync-icons [data-drop="${CSS.escape(d.key)}"]`);
        if (!el || el.dataset.kind !== d.kind) {
            const n = document.createElement('button');
            n.className = 'drop';
            n.dataset.drop = d.key;
            n.dataset.kind = d.kind;
            n.innerHTML = '<span class="badge" hidden></span>';
            wireDrop(n);
            if (el) el.replaceWith(n);
            el = n;
        }
        disc.before(el);
        const conn = connOf(d);
        el.title = conn ? `${d.name}\n${conn}` : d.name;
        el.setAttribute('aria-label', conn ? `${d.name}, ${conn}` : d.name);
        el.classList.toggle('live', Boolean(conn));
        drawDeviceIcon(el, d.kind, Boolean(conn));
        const queued = d.wifi?.queued || 0;
        el.classList.toggle('busy', syncing.has(d.key) || Boolean(d.wifi?.connected && queued));
        const b = el.querySelector('.badge');
        b.hidden = !queued;
        b.textContent = queued;
    }
}

/** Opens the device page for a device, or goes back to the collection when it's already showing. */
function openDevice(key) {
    closePop();
    $('#search').value = '';
    if (S.pivot === 'device' && S.dev === key && !S.np) return go({ pivot: 'collection', sub: 'music', search: '' });
    go({ pivot: 'device', sub: S.pivot === 'device' ? S.sub : 'summary', dev: key, dnav: S.dev === key ? S.dnav : freshNav(), search: '', np: false });
}

metro.on('wireless:changed', (w) => {
    for (const p of w.phones) if (!p.connected || !p.queued) delete S.syncs[`wifi:${p.id}`]; // left, or finished
    loadDevices(w);
});
metro.on('wireless:progress', (p) => {
    // The phone counts down what's left; how many this sync has done is counted here.
    const key = `wifi:${p.phoneId}`, was = S.syncs[key], done = (was?.done || 0) + 1;
    noteSync(key, p.left ? { done, total: done + p.left, id: p.id || was?.id } : null);
    if (p.result === 'failed') status(`${p.name}: ${p.error || 'a file didn’t copy'}`, { hold: 10000 });
    else if (p.left) status(`Syncing to ${p.name} over Wi-Fi…  ·  ${plural(p.left, 'file')} left`, { hold: 0 });
    else { status(`sync to ${p.name} complete`, { hold: 9000 }); sound('sync'); }
});

function dropInto(slot, ref) {
    if (slot === 'disc') addToBurn(itemsOf(ref));
    else if (ref === `playlist:${FAVORITES}`) status('Favorites stay on this computer.');
    else syncTo(slot, itemsOf(ref), playlistsOf(ref));
}

/** The burn list, over the disc icon. */
function openPop(slot, anchor) {
    const p = $('#pop');
    const list = store.burn.map(get).filter(Boolean);
    const tot = list.reduce((t, s) => t + s.len, 0), cap = 80 * 60, over = tot > cap;
    p.innerHTML = `<h3>burn list</h3><div class="meta">${fmt(tot)} of 80:00  ·  audio CD</div>
    <div class="cap-bar"><i style="width:${Math.min(100, (tot / cap) * 100)}%;background:${over ? 'var(--danger)' : 'var(--accent)'}"></i></div>
    <p style="margin-top:8px;color:${over ? 'var(--danger)' : 'var(--mute)'}">${over ? `Over by ${fmt(tot - cap)}. Remove some songs to fit one disc.` : list.length ? `${fmt(cap - tot)} left on the disc.` : 'Drag songs or albums onto the disc icon to build a CD.'}</p>
    ${list.length ? `<ol>${list.map((s) => `<li><span>${esc(s.title)}</span><span>${fmt(s.len)}</span></li>`).join('')}</ol>` : ''}
    <p style="color:var(--mute);font-size:12px">Metro Player can’t burn discs itself. Save the list as a playlist, then burn it with your disc-burning app.</p>
    <div class="acts"><button class="btn primary" data-act="burnsave"${list.length ? '' : ' disabled'}>save as playlist</button><button class="btn" data-act="burnclear"${list.length ? '' : ' disabled'}>clear list</button></div>`;
    p.hidden = false;
    p.dataset.slot = slot;
    const r = anchor.getBoundingClientRect();
    p.style.left = `${Math.max(8, Math.min(r.left, innerWidth - p.offsetWidth - 8))}px`;
    p.style.top = `${Math.max(8, r.top - p.offsetHeight - 10)}px`;
}
const closePop = () => { $('#pop').hidden = true; };

// ─── context menu ───────────────────────────────────────────────────────────
let menuAt = [0, 0];
function showMenu(x, y, ref, items) {
    while (items[items.length - 1] === '-') items.pop();
    const m = $('#menu');
    m.innerHTML = items.map((it) => (it === '-' ? '<hr>' : `<button role="menuitem" data-menu="${esc(it[1])}">${esc(it[0])}${it[2] ? '<span class="chk">✓</span>' : ''}</button>`)).join('');
    m.dataset.ref = ref;
    m.hidden = false;
    m.style.left = `${Math.min(x, innerWidth - m.offsetWidth - 6)}px`;
    m.style.top = `${Math.min(y, innerHeight - m.offsetHeight - 6)}px`;
    m.querySelector('button')?.focus();
    menuAt = [x, y];
}

/** "Sync to Pixel 7a" for each device. */
const syncItems = () => S.devs.map((d) => [`Sync to ${d.name}`, `sync:${d.key}`]);

function openMenu(x, y, ref, el = null) {
    const kind = ref.slice(0, ref.indexOf(':')), id = ref.slice(ref.indexOf(':') + 1);
    const onDev = inDeviceMusic() && connOf(devOf(S.dev)) ? [[`Delete from ${devOf(S.dev).name}`, 'devdel']] : [];
    if (inDeviceMusic() && ['album', 'artist', 'playlist'].includes(kind)) return openDeviceMenu(x, y, ref, onDev);
    if (el?.classList.contains('row') && inSelection(el)) { // several songs
        const several = [['Play', 'play'], '-', ...syncItems(), ['Add to Playlist…', 'pladdmenu'], ['Add to Burn List', 'burn'], ['Add to Now Playing', 'queue']];
        if (el.dataset.pidx !== undefined && inPlaylists() && !findPlaylist(S.playlist)?.fixed) several.push('-', ['Remove from playlist', `plremove:${placesOf(el).join()}`]);
        if (onDev.length) several.push('-', ...onDev);
        return showMenu(x, y, refOf(el), several);
    }
    const o = kind === 'playlist' ? findPlaylist(id) : get(id);
    if (!o) return;
    const items = [];
    const sep = () => items.push('-');
    const plRow = inPlaylists() && el?.closest('[data-pidx]');
    if (kind === 'playlist' && o.fixed) {
        items.push(['Play', 'play'], ['Add to Now Playing', 'queue'], '-', ['Add to Burn List', 'burn']);
    } else if (kind === 'playlist') {
        // Zune's order (PLAYLISTSPANEL)
        items.push(['Play', 'play'], '-', ...syncItems(), ['Add to Burn List', 'burn'], ['Add to Now Playing', 'queue'], '-', ['Rename', 'plrename'], ['Delete', 'pldel'], ['Remove duplicates', 'pldedupe']);
    } else if (kind === 'podcast' && o.local) {
        items.push(['Play Unplayed Episodes', 'play'], ['Mark All as Played', `podall:${id}`]);
    } else if (kind === 'podcast') {
        items.push(['Play Unplayed Episodes', 'play'], ['Check for New Episodes', `podrefresh:${id}`], ['Mark All as Played', `podall:${id}`], '-', ['Unsubscribe', `unsub:${id}`]);
    } else if (kind === 'dj') {
        items.push(['Start Smart DJ', 'play'], ['Show in Mixview', `mix:${id}`]);
    } else if (kind === 'picture' || kind === 'pfolder') {
        items.push(...syncItems());
        if (kind === 'picture') items.push(...(items.length ? ['-'] : []), ['Show in Folder', 'show']);
        if (!items.length) return;
    } else if (kind === 'book') {
        const sync = syncItems().filter(([, act]) => !inDeviceBooks() || act !== `sync:${S.dev}`);
        items.push(['Play', 'play'], ['Start Over', 'bookstart'], '-', ...(sync.length ? [...sync, '-'] : []));
        if (inDeviceBooks() && connOf(devOf(S.dev))) items.push([`Delete from ${devOf(S.dev).name}`, 'devdel'], '-');
        items.push(['Show in Folder', `showpart:${o.parts[0].id}`]);
    } else if (kind === 'song' && plRow && findPlaylist(S.playlist)) { // Zune's order (PLAYLISTCONTENTSPANEL)
        const p = findPlaylist(S.playlist), at = Number(plRow.dataset.pidx), r = store.ratings[id] || 0;
        items.push(['Play', 'play'], '-', ...syncItems(), ['Add to Playlist…', 'pladdmenu'], ['Add to Burn List', 'burn'], ['Add to Now Playing', 'queue'], '-', ['I Like It', 'rate:1', r > 0], ["I Don't Like It", 'rate:-1', r < 0]);
        if (!p.fixed) items.push(['Remove from playlist', `plremove:${at}`]);
        if (!p.fixed && inSongOrder() && p.ids.length > 1) {
            sep();
            if (at > 0) items.push(['Move up', `plup:${at}`]);
            if (at < p.ids.length - 1) items.push(['Move down', `pldown:${at}`]);
        }
        items.push('-', ['View in collection', 'plview'], '-', ['Show in Mixview', `mix:${o.artist.id}`], ['Start Smart DJ', `dj:${o.artist.id}`], '-', ['Show in Folder', 'show']);
    } else {
        items.push(['Play', 'play'], ['Add to Now Playing', 'queue']);
        if (kind === 'episode') {
            const here = episodeFile(o);
            items.push([o.played ? 'Mark as Unplayed' : 'Mark as Played', `played:${o.played ? 0 : 1}`], '-');
            if (!o.video) items.push(...syncItems().filter(([, act]) => !inDevicePods() || act !== `sync:${S.dev}`));
            if (inDevicePods() && connOf(devOf(S.dev))) items.push([`Delete from ${devOf(S.dev).name}`, 'devdel']);
            if (!o.local && !o.video) items.push('-', S.downloads[id] ? ['Stop Download', 'dl'] : here ? ['Delete Download', 'dldel'] : ['Download', 'dl']);
            if (here) items.push(['Show in Folder', `showpart:${here}`]);
        }
        if (kind === 'album' || kind === 'artist') items.push([store.pins.includes(ref) ? 'Remove from Quickplay' : 'Pin to Quickplay', 'pin']);
        if (kind !== 'episode') {
            sep();
            items.push(...syncItems());
            if (kind !== 'video') items.push(['Add to Burn List', 'burn']);
            if (kind !== 'video') items.push(['Add to Playlist…', 'pladdmenu']);
        }
        if (kind === 'song') {
            const r = store.ratings[id] || 0;
            sep();
            items.push(['I Like It', 'rate:1', r > 0], ["I Don't Like It", 'rate:-1', r < 0]);
        }
        const ar = kind === 'artist' ? o : o.artist;
        if (ar && (kind === 'song' || kind === 'album' || kind === 'artist')) { sep(); items.push(['Show in Mixview', `mix:${ar.id}`], ['Start Smart DJ', `dj:${ar.id}`]); }
        if (kind === 'song' || kind === 'video') { sep(); items.push(['Show in Folder', 'show']); }
        if (onDev.length) items.push('-', ...onDev);
    }
    showMenu(x, y, ref, items);
}
/** The menu of an album, artist or playlist on the device page: it acts on the songs that are on the device. */
function openDeviceMenu(x, y, ref, onDev) {
    const songs = shownRef(ref), o = get(ref.slice(ref.indexOf(':') + 1)), items = [];
    if (itemsOf(songs).length) {
        items.push(['Play', 'play'], ['Add to Now Playing', 'queue'], '-', ...syncItems().filter(([, act]) => act !== `sync:${S.dev}`), ['Add to Burn List', 'burn'], ['Add to Playlist…', 'pladdmenu'], '-');
        const ar = o?.kind === 'artist' ? o : o?.artist;
        if (ar) items.push(['Show in Mixview', `mix:${ar.id}`], ['Start Smart DJ', `dj:${ar.id}`], '-');
    }
    if (songs !== 'songs:') items.push(...onDev);
    if (items.length) showMenu(x, y, songs, items);
}
const closeMenu = () => { $('#menu').hidden = true; };

async function doMenu(act, ref) {
    closeMenu();
    const id = ref.slice(ref.indexOf(':') + 1);
    const items = itemsOf(ref);
    const [verb, arg] = act.split(':');
    switch (verb) {
    case 'play': return playRef(ref);
    case 'queue': {
        player.enqueue(items);
        return status(`${plural(items.length, 'item')} added to now playing`);
    }
    case 'pin':
        store.pins = store.pins.includes(ref) ? store.pins.filter((p) => p !== ref) : [ref, ...store.pins];
        persist('pins');
        if (S.pivot === 'quickplay') renderView();
        return;
    case 'sync': return syncTo(act.slice('sync:'.length), items, playlistsOf(ref));
    case 'burn': return addToBurn(items);
    case 'pladdmenu': return showMenu(menuAt[0], menuAt[1], ref, [
        ...store.playlists.slice().sort((a, b) => a.name.localeCompare(b.name)).map((p) => [p.name, `pladd:${p.id}`]), ...(store.playlists.length ? ['-'] : []), ['New playlist', 'plnewwith'],
    ]);
    case 'pladd': return addToPlaylist(arg, items);
    case 'plnewwith':
        if (!items.some((i) => i.kind === 'song')) return status('Only songs can go on a playlist.');
        return openNameDialog({ items });
    case 'plremove': return removeAt(S.playlist, arg.split(',').map(Number));
    case 'plup': return moveTo(S.playlist, [Number(arg)], Number(arg) - 1);
    case 'pldown': return moveTo(S.playlist, [Number(arg)], Number(arg) + 2);
    case 'plview': { const s = get(id); return s && viewInCollection(s); }
    case 'plrename': return renamePlaylist(id);
    case 'pldedupe': return removeDuplicates(id);
    case 'devdel': return ref.startsWith('book:') ? deleteBookFromDevice(get(id)) : ref.startsWith('episode:') ? deleteEpisodeFromDevice(get(id)) : deleteFromDevice(id.split(','));
    case 'dl': return toggleDownload(get(id));
    case 'dldel': {
        const e = get(id), r = await metro.deleteDownload(e.pod.id, e.id);
        return r.ok ? undefined : status(r.error, { hold: 9000 });
    }
    case 'pldel': return openDeleteDialog(id);
    case 'rate': return setRating(id, (store.ratings[id] || 0) === Number(arg) ? 0 : Number(arg));
    case 'mix': S.mixFocus = arg; openNP('mix'); if (S.npMode === 'mix') renderMix(); return;
    case 'dj': return smartDJ(get(arg));
    case 'show': return metro.showFile(id);
    case 'showpart': return metro.showFile(arg);
    case 'bookstart': {
        delete store.books[id];
        persist('books');
        playBook(get(id));
        return refreshView();
    }
    case 'played': {
        const e = get(id);
        await markPlayed(e, arg === '1');
        if (e.played) { delete store.positions[id]; persist('positions'); }
        return renderView();
    }
    case 'podrefresh': status('checking for new episodes…', { hold: 0 }); return metro.refreshPodcasts(arg).then(podRefreshDone);
    case 'podall': {
        const p = get(arg);
        for (const e of p.eps) if (!e.played) markPlayed(e, true);
        return renderView();
    }
    case 'unsub': {
        const p = get(arg);
        await metro.removePodcast(arg);
        return status(`Unsubscribed from ${p?.title || 'the podcast'}.`);
    }
    default:
    }
}

function toggleDownload(e) {
    if (S.downloads[e.id]) metro.stopDownload(e.pod.id, e.id);
    else if (!e.file) download(e);
}

function podRefreshDone(r) {
    status(r?.errors?.length ? r.errors[0] : 'podcasts are up to date', { hold: 9000 });
}

// ─── pictures lightbox ──────────────────────────────────────────────────────
let lbIndex = 0, slideTimer = null;
function openLightbox(i, slideshow = false) {
    lbIndex = i;
    drawLightbox();
    $('#lightbox').hidden = false;
    if (slideshow) toggleSlideshow(true);
    $('#lightbox .lb-close')?.focus();
}
function drawLightbox() {
    const f = M.pictureFolders[S.folder];
    if (!f) return;
    const p = f.pics[lbIndex];
    $('#lightbox').innerHTML = `<div class="lb-top"><b>${esc(f.title)}</b><span class="acts"><button class="tb" data-act="lbplay" aria-label="${slideTimer ? 'Stop slide show' : 'Play slide show'}" title="${slideTimer ? 'Stop slide show' : 'Play slide show'}" style="color:#fff">${slideTimer ? I.pause : I.slideshow}</button><button class="tb lb-close" data-act="lbclose" aria-label="Close" title="Close" style="color:#fff">${I.close}</button></span></div>
    <div class="lb-img"><button class="tb" data-act="lbprev" aria-label="Previous picture">${I.prev}</button><img src="${p.src}" alt="${esc(p.name)}"><button class="tb" data-act="lbnext" aria-label="Next picture">${I.next}</button></div>
    <div class="cap2">${esc(p.name)}  ·  ${lbIndex + 1} of ${f.pics.length}</div>`;
}
function stepLightbox(d) {
    const n = M.pictureFolders[S.folder]?.pics.length || 1;
    lbIndex = (lbIndex + d + n) % n;
    drawLightbox();
}
function toggleSlideshow(on = !slideTimer) {
    clearInterval(slideTimer);
    slideTimer = on ? setInterval(() => stepLightbox(1), 4000) : null;
    drawLightbox();
}
function closeLightbox() { clearInterval(slideTimer); slideTimer = null; $('#lightbox').hidden = true; }

// ─── about, compact, window ─────────────────────────────────────────────────
function openAbout() { $('#about').hidden = false; $('#aboutClose').focus(); }
function closeAbout() { $('#about').hidden = true; $('#helpBtn').focus(); }

// ─── pairing a phone for wireless sync ──────────────────────────────────────
let pairTimer = null;

async function openPair() {
    const r = await metro.pairPhone();
    if (r.error) return status(r.error);
    $('#pairCard').innerHTML = `<h2 id="pairTitle">pair a phone</h2>
    <ol class="pair-steps"><li>On your phone, open Metro Player, then settings, sync.</li><li>Tap <b>pair with computer</b> and type this code:</li></ol>
    <p class="pair-code">${esc(r.code)}</p>
    <p class="fine">Waiting for your phone. This code works for 10 minutes.</p>
    <div class="about-acts"><button class="btn" data-act="pairclose">cancel</button></div>`;
    $('#pair').hidden = false;
    $('#pairCard [data-act="pairclose"]').focus();
    clearTimeout(pairTimer);
    pairTimer = setTimeout(() => pairEnded({ state: 'expired' }), Math.max(0, r.expiresAt - Date.now()));
}

function pairEnded({ state, name }) {
    if ($('#pair').hidden) return;
    clearTimeout(pairTimer);
    const text = state === 'paired' ? `${esc(name)} is paired with this computer.`
        : state === 'locked' ? 'Too many wrong codes were tried, so this code stopped working.'
            : 'This code has expired.';
    const acts = state === 'paired' ? '<button class="btn primary" data-act="pairclose">done</button>'
        : '<button class="btn" data-act="pairclose">close</button><button class="btn primary" data-act="pairphone">new code</button>';
    $('#pairCard').innerHTML = `<h2 id="pairTitle">${state === 'paired' ? 'paired' : 'pair a phone'}</h2><p>${text}</p><div class="about-acts">${acts}</div>`;
    $('#pairCard .btn.primary').focus();
}

function closePair() {
    clearTimeout(pairTimer);
    $('#pair').hidden = true;
    metro.stopPairing();
    $('#pairBtn')?.focus();
}

metro.on('wireless:pairing', pairEnded);
metro.on('wireless:changed', (w) => {
    if (inSettings('device', 'wireless')) fillWireless(w);
});

function setCompact(on) {
    S.compact = on;
    document.body.classList.toggle('compact', on);
    $('#mini').hidden = !on;
    closeMenu(); closePop();
    metro.win('compact', on);
    if (!on) setTimeout(() => { drawRibbons(); if (S.np) { buildMosaic(); if (S.npMode === 'mix') renderMix(); } }, 120);
}

function setWinState({ maximized }) {
    $$('[data-win="maximize"]').forEach((b) => {
        b.innerHTML = maximized ? I.restore : I.max;
        b.setAttribute('aria-label', maximized ? 'Restore' : 'Maximize');
        b.title = maximized ? 'Restore' : 'Maximize';
    });
}
metro.on('win:state', setWinState);

function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else $('#app').requestFullscreen().catch(() => {});
}

// ─── ribbons ────────────────────────────────────────────────────────────────
const accent = () => ACCENTS.find((a) => a.id === accentId(store.settings.accent)) || ACCENTS[0];
function applyAccent() {
    const a = accent();
    document.documentElement.style.setProperty('--accent', a.a);
    document.documentElement.style.setProperty('--flame', a.b);
    drawRibbons();
}
function drawRibbons() {
    // Full-window art goes on #wallpaper, corner art on #ribbons.
    const full = fillsWindow(store.settings.bgArt);
    const on = store.settings.ribbons;
    $('#wallpaper').hidden = !on || !full;
    $('#ribbons').hidden = !on || full;
    if (!on) return;
    const c = $(full ? '#wallpaper' : '#ribbons');
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    const d = Math.min(2, devicePixelRatio || 1);
    c.width = Math.round(w * d); c.height = Math.round(h * d);
    const x = c.getContext('2d');
    x.setTransform(d, 0, 0, d, 0, 0);
    const css = getComputedStyle(document.documentElement);
    const al = parseFloat(css.getPropertyValue('--ribbon-alpha')) || 1;
    drawArt(x, w, h, store.settings.bgArt, accent(), al, css.getPropertyValue('--bg').trim());
}
/** Redraws the background-art previews in display settings, in the current colours. */
document.addEventListener('artpreviews', () => paintArtPreviews());
function paintArtPreviews() {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#000';
    $$('canvas[data-artprev]').forEach((c) => paintPreview(c, c.dataset.artprev, accent(), bg));
}
let resizeTimer;
addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (S.compact) return; drawRibbons(); if (S.np) { buildMosaic(); if (S.npMode === 'mix') renderMix(); } }, 150);
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', drawRibbons);

// ─── video poster frames ────────────────────────────────────────────────────
let thumbsBusy = false;
function captureThumb(probe, v) {
    return new Promise((resolve) => {
        let done = false;
        const finish = (info) => {
            if (done) return;
            done = true; clearTimeout(timer);
            probe.onloadedmetadata = probe.onseeked = probe.onerror = null;
            resolve(info);
        };
        const timer = setTimeout(() => finish({ failed: true }), 15000);
        probe.onerror = () => finish({ failed: true });
        probe.onloadedmetadata = () => {
            const d = probe.duration;
            probe.currentTime = Number.isFinite(d) ? Math.min(d * 0.1, 60) : 1;
        };
        probe.onseeked = () => {
            const vw = probe.videoWidth, vh = probe.videoHeight;
            if (!vw || !vh) return finish({ duration: probe.duration, failed: true });
            try {
                const c = document.createElement('canvas');
                c.width = 320; c.height = 180;
                const x = c.getContext('2d');
                const s = Math.max(320 / vw, 180 / vh);
                x.drawImage(probe, (320 - vw * s) / 2, (180 - vh * s) / 2, vw * s, vh * s);
                finish({ duration: probe.duration, thumb: c.toDataURL('image/jpeg', 0.8) });
            } catch {
                finish({ duration: probe.duration, failed: true });
            }
        };
        probe.src = v.src;
    });
}
async function queueThumbs() {
    if (thumbsBusy) return;
    thumbsBusy = true;
    const probe = $('#probe');
    for (const v of M.videos.filter((x) => !x.thumb)) {
        const rec = await metro.videoInfo(v.id, await captureThumb(probe, v));
        if (!rec) continue;
        v.thumb = rec.thumb;
        if (rec.duration) v.len = rec.duration;
        const im = document.querySelector(`img[data-thumb="${CSS.escape(v.id)}"]`);
        if (im && rec.thumb && rec.thumb !== 'none') im.src = `media://lib/art/${encodeURIComponent(rec.thumb)}`;
    }
    probe.removeAttribute('src');
    probe.load();
    thumbsBusy = false;
}

// ─── events ─────────────────────────────────────────────────────────────────

document.addEventListener('click', async (e) => {
    const t = e.target;
    if (!t.closest('#menu')) closeMenu();
    if (!t.closest('#pop') && !t.closest('[data-drop]')) closePop();
    let el;
    if ((el = t.closest('[data-menu]'))) return doMenu(el.dataset.menu, $('#menu').dataset.ref);
    if (quickplayClick(e, { play: (ref) => { playRef(ref); openNP('mosaic'); }, dj: smartDJ, goCollection: () => go({ pivot: 'collection', sub: 'music', search: '', np: false }) })) return;
    if ((el = t.closest('button[data-dl]'))) return toggleDownload(get(el.dataset.dl));
    if ((el = t.closest('[data-heart]'))) {
        const id = el.dataset.heart, r = store.ratings[id] || 0;
        return setRating(id, r === 0 ? 1 : r === 1 ? -1 : 0);
    }
    if ((el = t.closest('[data-win]'))) return metro.win(el.dataset.win);
    if ((el = t.closest('[data-act]'))) {
        if (el.dataset.held) { delete el.dataset.held; return; }
        return act(el.dataset.act, el);
    }
    if ((el = t.closest('[data-pivot]'))) {
        const p = el.dataset.pivot;
        if (p === S.pivot && !S.np) return;
        $('#search').value = '';
        return go({ pivot: p, sub: (SUBS[p] || [])[0] || '', search: '', np: false });
    }
    if ((el = t.closest('[data-sub]'))) { if (el.dataset.sub !== S.sub) go({ sub: el.dataset.sub }); return; }
    if ((el = t.closest('[data-npmode]'))) {
        const m = el.dataset.npmode;
        if (m === S.npMode) return;
        nav.push(snap());
        S.npMode = m;
        if (m === 'mix') S.mixFocus = cur()?.artist?.id || S.mixFocus;
        showNP(); renderChrome();
        return;
    }
    if ((el = t.closest('[data-play]'))) { e.stopPropagation(); return playRef(shownRef(el.dataset.play)); }
    if ((el = t.closest('[data-mx]'))) { S.mixFocus = el.dataset.mx; return renderMix(); }
    if ((el = t.closest('[data-qi]'))) return player.jump(Number(el.dataset.qi));
    if ((el = t.closest('[data-drop]'))) {
        if (el.dataset.drop === 'playlist') return; // its own click handler, in playlists.js
        if (el.dataset.drop !== 'disc') return openDevice(el.dataset.drop);
        const p = $('#pop');
        if (!p.hidden && p.dataset.slot === 'disc') return closePop();
        return openPop('disc', el);
    }
    if ((el = t.closest('[data-devchoose]'))) {
        const slot = el.dataset.devchoose;
        await metro.chooseDevice(slot);
        await loadDevices();
        fillDeviceRows();
        return;
    }
    if ((el = t.closest('[data-devmanage]'))) {
        closePop();
        $('#search').value = '';
        return go({ pivot: 'settings', sub: 'device', spane: 'sync', search: '', np: false });
    }
    if ((el = t.closest('[data-wlscan]'))) {
        el.disabled = true;
        metro.scanPhone(el.dataset.wlscan);
        return;
    }
    if ((el = t.closest('[data-devscan]'))) {
        const slot = el.dataset.devscan;
        el.disabled = true;
        metro.scanDevice(slot, true); // full: also catches files edited in place
        return;
    }
    if ((el = t.closest('[data-phoneforget]'))) {
        await metro.forgetPhone(el.dataset.phoneforget);
        loadDevices();
        return fillWireless();
    }
    if ((el = t.closest('[data-devforget]'))) {
        const slot = el.dataset.devforget;
        await metro.forgetDevice(slot);
        await loadDevices();
        fillDeviceRows();
        return;
    }
    if ((el = t.closest('[data-goartist]'))) {
        $('#search').value = '';
        return go({ pivot: 'collection', sub: 'music', mview: 'artists', artist: el.dataset.goartist, album: null, search: '' });
    }
    if ((el = t.closest('[data-mview]'))) { 
        const mview = el.dataset.mview;
        if (mview !== place().mview) go(S.pivot === 'device' ? { dnav: { ...S.dnav, mview, album: null } } : { mview, album: null });
        return;
    }
    if ((el = t.closest('[data-genre]'))) {
        S.genre = el.dataset.genre || null;
        S.album = null;
        $$('#genreList .list-item').forEach((b) => b.classList.toggle('sel', b === el));
        fillAlbums(); fillSongs();
        $('#songList').scrollTop = 0; $('#albumGrid').scrollTop = 0;
        return;
    }
    if ((el = t.closest('[data-plsort]'))) {
        sortPlaylist(el.dataset.plsort);
        return $(`[data-plsort="${el.dataset.plsort}"]`)?.focus({ focusVisible: e.detail === 0 });
    }
    if ((el = t.closest('[data-playlist]'))) {
        S.playlist = el.dataset.playlist;
        $$('#plList .list-item').forEach((b) => b.classList.toggle('sel', b === el));
        return fillPlaylist();
    }
    if ((el = t.closest('[data-devpl]'))) {
        S.dnav.playlist = el.dataset.devpl;
        $$('#plList .list-item').forEach((b) => b.classList.toggle('sel', b === el));
        return fillPlaylist();
    }
    if ((el = t.closest('[data-artist]'))) {
        place().artist = el.dataset.artist || null;
        place().album = null;
        $$('#artistList .list-item').forEach((b) => b.classList.toggle('sel', b === el));
        fillAlbums(); fillSongs();
        $('#songList').scrollTop = 0; $('#albumGrid').scrollTop = 0;
        return;
    }
    if ((el = t.closest('.tile[data-ref]'))) {
        const id = el.dataset.ref.slice(el.dataset.ref.indexOf(':') + 1);
        if (S.pivot === 'collection' || inDeviceMusic()) {
            const at = place();
            at.album = at.album === id ? null : id;
            $$('.tile').forEach((x) => x.classList.toggle('sel', x.dataset.ref === `album:${at.album}`));
            fillSongs();
            $('#songList').scrollTop = 0;
        } else $$('.tile').forEach((x) => x.classList.toggle('sel', x === el));
        return;
    }
    if ((el = t.closest('.row[data-ref]'))) return selectRow(el, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });
    if ((el = t.closest('.qtile,.vtile'))) return activate(el);
    if ((el = t.closest('[data-vfolder]'))) { S.vfolder = el.dataset.vfolder; return renderView(); }
    if ((el = t.closest('[data-folder]'))) { S.folder = Number(el.dataset.folder); return renderView(); }
    if ((el = t.closest('[data-pic]'))) return openLightbox(Number(el.dataset.pic));
    if ((el = t.closest('[data-pod]'))) {
        if (inDevicePods()) S.devPod = el.dataset.ref.slice('podcast:'.length); else S.pod = Number(el.dataset.pod);
        return renderView();
    }
    if ((el = t.closest('[data-book]'))) { S.book = el.dataset.book; return renderView(); }
    if ((el = t.closest('.row[data-chapter]'))) return selectRow(el);
    if ((el = t.closest('[data-spane]'))) { S.spane = el.dataset.spane; return renderView(); }
    if ((el = t.closest('[data-rmfolder]'))) { setLibraries(await metro.removeLibraryFolder(el.dataset.lib, el.dataset.rmfolder)); return renderView(); }
    if ((el = t.closest('[data-chooselib]'))) { setLibraries(await metro.chooseLibrary(el.dataset.chooselib)); return renderView(); }
    if ((el = t.closest('[data-accent]'))) {
        await saveSettings({ accent: el.dataset.accent });
        applyAccent();
        paintArtPreviews();
        $$('[data-accent]').forEach((b) => b.setAttribute('aria-pressed', b === el));
        return;
    }
    if ((el = t.closest('[data-bgart]'))) {
        await saveSettings({ bgArt: el.dataset.bgart, ribbons: true });
        drawRibbons();
        $$('[data-bgart]').forEach((b) => b.setAttribute('aria-pressed', b === el));
        const box = $('#optRibbons');
        if (box) box.checked = true;
        return;
    }
    if ((el = t.closest('[data-theme-mode]'))) {
        await saveSettings({ theme: el.dataset.themeMode });
        $$('[data-theme-mode]').forEach((b) => b.setAttribute('aria-pressed', b === el));
        setTimeout(() => { drawRibbons(); paintArtPreviews(); }, 50);
        return;
    }
    if (t.closest('#npVideoEl')) return player.toggle();
});

/** The library locations the main process sends back after one changes. */
function setLibraries(lib) {
    if (lib && typeof lib === 'object') store.libraries = lib;
}

async function act(a, el = null) {
    switch (a) {
    case 'play': return player.toggle();
    case 'next': return player.next(false);
    case 'prev': return player.prev();
    case 'shuffle': return player.setShuffle(!P.shuffle);
    case 'repeat': return player.setRepeat(!P.repeat);
    case 'mute': return player.setMuted(!P.muted);
    case 'nplist': S.npListHidden = !S.npListHidden; $('#np').classList.toggle('nolist', S.npListHidden); return updateZuneTransport();
    case 'fullscreen': return toggleFullscreen();
    case 'np': if (S.np) back(); else openNP('mosaic'); return;
    case 'compact': return setCompact(!S.compact);
    case 'pairphone': return openPair();
    case 'syncoptions': $('#search').value = ''; return go({ pivot: 'settings', sub: 'device', spane: 'sync', search: '', np: false });
    case 'settingsok': return leaveSettings(true);
    case 'settingscancel': return leaveSettings(false);
    case 'pairclose': return closePair();
    case 'separate': setLibraries(await metro.setLibrariesSeparate(true)); return renderView();
    case 'align': S.aligning = true; return renderView();
    case 'alignno': S.aligning = false; return renderView();
    case 'alignyes': S.aligning = false; setLibraries(await metro.setLibrariesSeparate(false)); return renderView();
    case 'resetwarnings': await saveSettings({ hiddenWarnings: [] }); return renderView();
    case 'bookplay': return playBook(get(S.book));
    case 'updatecheck': return metro.checkForUpdate();
    case 'updateget': return metro.downloadUpdate();
    case 'updaterestart': return metro.restartToUpdate();
    case 'rescan': S.scanning = true; status('updating collection…', { hold: 0 }); return metro.rescan();
    case 'slideshow': return openLightbox(0, true);
    case 'lbplay': return toggleSlideshow();
    case 'lbclose': return closeLightbox();
    case 'lbprev': return stepLightbox(-1);
    case 'lbnext': return stepLightbox(1);
    case 'podrefresh': status('checking for new episodes…', { hold: 0 }); return metro.refreshPodcasts().then(podRefreshDone);
    case 'burnsave': {
        const r = await metro.savePlaylist(store.burn);
        closePop();
        if (r.ok) status(`saved ${r.file}`, { hold: 9000 }); else if (!r.canceled) status(r.error, { hold: 9000 });
        return;
    }
    case 'plnew': return openNameDialog({ navigate: true });
    case 'plplay': return S.playlist && playRef(`playlist:${S.playlist}`);
    case 'burnclear': store.burn = []; persist('burn'); updateBadges(); return openPop('disc', $('[data-drop="disc"]'));
    default:
    }
}

document.addEventListener('dblclick', (e) => {
    if (e.target.closest('#npVideoEl')) return toggleFullscreen();
    const ch = e.target.closest('.row[data-chapter]');
    if (ch) return playChapter(get(S.book), Number(ch.dataset.chapter));
    const el = e.target.closest('.row[data-ref],.tile[data-ref],.hist[data-ref],.rank[data-ref],.pl-item[data-ref],#genreList [data-ref]');
    if (!el || e.target.closest('[data-heart],[data-play],button[data-dl]')) return;
    if (el.classList.contains('row')) playFromRow(el); else playRef(shownRef(el.dataset.ref));
});

document.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('[data-ref]');
    if (!el) return;
    e.preventDefault();
    closePop();
    if (el.classList.contains('row') && !inSelection(el)) selectRow(el);
    openMenu(e.clientX, e.clientY, el.dataset.ref, el);
});

document.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.namesort) { await saveSettings({ [t.dataset.namesort]: t.value }); refreshView(); return; }
    if (t.name === 'startView') { await saveSettings({ startView: t.value }); return; }
    if (t.hasAttribute('data-bookspeed')) { await saveSettings({ bookSpeed: Number(t.value) }); player.speedChanged(); return; }
    if (t.dataset.devlink) { await metro.linkDevice(t.dataset.devlink, t.value || null); await loadDevices(); return fillDeviceRows(); }
    if (t.id === 'optWireless') {
        t.disabled = true;
        const w = await metro.setWireless(t.checked);
        t.disabled = false;
        return fillWireless(w);
    }
    if (t.dataset.opt) {
        await saveSettings({ [t.dataset.opt]: t.checked });
        if (t.dataset.opt === 'ribbons') drawRibbons();
    }
});

// ─── column resize ─────────────────────────────────────────────────────
// Dragging the handle left of the song column sets its width; the albums take the rest. In the
// playlists view the handle sets the width of the list of playlists instead.
const songPaneW = () => $('.songs-pane')?.getBoundingClientRect().width || 0;
function clampSongW(w) {
    const panes = $('.music .panes');
    if (!panes) return w;
    const albums = panes.querySelector('.pane[aria-label="Albums"]').getBoundingClientRect().width;
    return Math.max(200, Math.min(w, songPaneW() + albums - 220));
}
const SPLIT = {
    songs: { key: 'songPaneWidth', way: -1, width: songPaneW, clamp: clampSongW, set: setSongWidth },
    playlists: {
        key: 'playlistPaneWidth', way: 1, set: setPlaylistsWidth,
        width: () => $('.pl-lists')?.getBoundingClientRect().width || 0,
        clamp: (w) => Math.max(115, Math.min(w, ($('.plv')?.clientWidth || 0) * 0.4)),
    },
};
const splitOf = (h) => SPLIT[h.dataset.split] || SPLIT.songs;
document.addEventListener('pointerdown', (e) => {
    const h = e.target.closest?.('.splitter');
    if (!h || e.button !== 0) return;
    e.preventDefault();
    const sp = splitOf(h), x0 = e.clientX, w0 = sp.width();
    let w = w0;
    try { h.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    h.classList.add('drag');
    document.body.classList.add('resizing');
    const move = (ev) => { w = sp.clamp(w0 + sp.way * (ev.clientX - x0)); sp.set(w); };
    const up = () => {
        h.removeEventListener('pointermove', move);
        h.classList.remove('drag');
        document.body.classList.remove('resizing');
        if (w !== w0) saveSettings({ [sp.key]: Math.round(w) });
    };
    h.addEventListener('pointermove', move);
    h.addEventListener('pointerup', up, { once: true });
    h.addEventListener('pointercancel', up, { once: true });
});
document.addEventListener('dblclick', (e) => {
    const h = e.target.closest?.('.splitter');
    if (!h) return;
    const sp = splitOf(h);
    sp.set(0);
    saveSettings({ [sp.key]: 0 });
});
document.addEventListener('keydown', (e) => {
    if (!e.target.classList?.contains('splitter') || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const sp = splitOf(e.target);
    const w = sp.clamp(sp.width() + sp.way * (e.key === 'ArrowLeft' ? -20 : 20));
    sp.set(w);
    saveSettings({ [sp.key]: Math.round(w) });
});

document.addEventListener('submit', async (e) => {
    if (e.target.id !== 'podForm') return;
    e.preventDefault();
    const input = $('#podUrl');
    const url = input.value.trim();
    if (!url) { $('#podMsg').textContent = 'Paste a feed address first.'; return; }
    $('#podMsg').className = 'pod-msg';
    $('#podMsg').textContent = 'subscribing…';
    input.disabled = true;
    const r = await metro.subscribe(url);
    if (r.ok) {
        S.pod = Math.max(0, M.podcasts.findIndex((p) => p.id === r.id));
        renderView();
        $('#podMsg').textContent = `Subscribed to ${r.title}.`;
    } else {
        const msg = $('#podMsg');
        if (msg) { msg.className = 'pod-msg err'; msg.textContent = r.error; }
        const inp = $('#podUrl');
        if (inp) { inp.disabled = false; inp.value = url; inp.focus(); }
    }
});

document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (quickplayKey(e)) { e.preventDefault(); return; }
    if (e.key === 'Delete' && t.classList?.contains('row') && t.dataset.pidx !== undefined && inPlaylists()) {
        const places = placesToRemove(t), at = places[0];
        removeAt(S.playlist, places);
        return $(`#plPane [data-pidx="${Math.min(at, (findPlaylist(S.playlist)?.ids.length || 1) - 1)}"]`)?.focus();
    }
    if (e.key === 'Delete' && t.classList?.contains('pl-item') && inPlaylists()) return openDeleteDialog(t.dataset.playlist);
    if (e.key === 'F2' && t.classList?.contains('pl-item') && inPlaylists()) return renamePlaylist(t.dataset.playlist);
    const typing = t.closest?.('input,select,textarea');
    if (e.key === 'Delete' && !typing && !dialogOpen() && $('#menu').hidden && inDeviceMusic() && !S.np) return deleteFromDevice(selectedIn('device'));
    if (e.key === 'Delete' && !typing && !dialogOpen() && $('#menu').hidden && inDeviceBooks() && !S.np) return deleteBookFromDevice(get(S.book));
    if (e.key === 'Delete' && !typing && !dialogOpen() && $('#menu').hidden && inDevicePods() && !S.np) return deleteEpisodeFromDevice(get($('.view .row.ep.sel')?.dataset.ref.slice('episode:'.length)));
    if (e.key === 'Escape') {
        if (closeDialog()) return;
        if (!$('#menu').hidden) return closeMenu();
        if (!$('#pop').hidden) return closePop();
        if (!$('#about').hidden) return closeAbout();
        if (!$('#pair').hidden) return closePair();
        if (document.fullscreenElement) return document.exitFullscreen();
        if (S.compact) return setCompact(false);
        if (typing) { t.blur(); return; }
        if (clearSelection()) return;
        return back();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); if (S.compact) setCompact(false); $('#search').focus(); $('#search').select(); return; }
    if (!$('#menu').hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const b = $$('#menu button');
        const i = b.indexOf(document.activeElement);
        b[(i + (e.key === 'ArrowDown' ? 1 : -1) + b.length) % b.length].focus();
        return;
    }
    if (typing) return;
    if (!$('#lightbox').hidden) {
        if (e.key === 'ArrowLeft') stepLightbox(-1);
        if (e.key === 'ArrowRight') stepLightbox(1);
        return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !S.np && !dialogOpen() && selectAll(t.closest?.('[data-list]') || $('.view [data-list]'))) { e.preventDefault(); return; }
    if (e.code === 'Space' && !t.closest('button,[role="button"],[role="menuitem"]')) { e.preventDefault(); player.toggle(); return; }
    if (e.key === 'Enter') {
        const ch = t.closest?.('.row[data-chapter]');
        if (ch) { e.preventDefault(); selectRow(ch); return playChapter(get(S.book), Number(ch.dataset.chapter)); }
        const el = t.closest?.('.row[data-ref],.tile[data-ref],.qtile,.vtile');
        if (el) { e.preventDefault(); if (el.classList.contains('row')) { if (inSelection(el)) playRef(refOf(el)); else { selectRow(el); playFromRow(el); } } else activate(el); }
        return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && t.classList?.contains('row')) {
        e.preventDefault();
        const down = e.key === 'ArrowDown';
        let n = down ? t.nextElementSibling : t.previousElementSibling;
        while (n && !n.classList.contains('row')) n = down ? n.nextElementSibling : n.previousElementSibling;
        if (n) { n.focus(); selectRow(n, { range: e.shiftKey }); }
        return;
    }
    if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
        const el = t.closest?.('[data-ref]');
        if (el) { e.preventDefault(); const r = el.getBoundingClientRect(); openMenu(r.left + 20, r.top + r.height / 2, el.dataset.ref, el); }
    }
});

// Drag onto a playlist (its name in the list, or its open song list). A song dragged within the
// open playlist moves to where it's dropped; anything else goes on the end.
const PIDX = 'application/x-metro-pidx';
const plTarget = (e) => e.target.closest?.('[data-playlist],[data-pldrop]');
const INS = ['ins-before', 'ins-after', 'drop-on'];
const clearIns = () => $$('.ins-before,.ins-after,.drop-on').forEach((x) => x.classList.remove(...INS));
/** Within the open playlist: the row under the pointer and whether the drop goes before it. */
function insertAt(e) {
    const row = e.target.closest('.row[data-pidx]');
    if (!row) return null;
    const r = row.getBoundingClientRect();
    return { row, before: e.clientY < r.top + r.height / 2 };
}
document.addEventListener('dragover', (e) => {
    const el = plTarget(e);
    if (!el || !e.dataTransfer.types.includes('application/x-metro-ref')) return;
    e.preventDefault();
    const moving = e.dataTransfer.types.includes(PIDX) && el.dataset.pldrop;
    e.dataTransfer.dropEffect = moving ? 'move' : 'copy';
    clearIns();
    const at = moving && inSongOrder() ? insertAt(e) : null;
    if (at) at.row.classList.add(at.before ? 'ins-before' : 'ins-after');
    else if (!moving) el.classList.add('drop-on');
});
document.addEventListener('dragleave', (e) => { const el = plTarget(e); if (el && !el.contains(e.relatedTarget)) clearIns(); });
document.addEventListener('drop', (e) => {
    const el = plTarget(e);
    if (!el) return;
    e.preventDefault();
    clearIns();
    const ref = e.dataTransfer.getData('application/x-metro-ref');
    const id = el.dataset.playlist || el.dataset.pldrop;
    const moving = e.dataTransfer.getData(PIDX);
    if (moving && el.dataset.pldrop && moving.startsWith(`${id}:`)) {
        const from = moving.slice(id.length + 1).split(',').map(Number);
        const at = insertAt(e);
        if (!inSongOrder()) return openSequenceDialog(() => sortPlaylist('n'));
        const to = at ? Number(at.row.dataset.pidx) + (at.before ? 0 : 1) : findPlaylist(id).ids.length;
        return moveTo(id, from, to);
    }
    if (ref && ref !== `playlist:${id}`) addToPlaylist(id, itemsOf(ref));
});

/**
 * Drags a very faint copy of the item, so it doesn't hide what it's being dropped on. Chromium
 * leaves the dragged element's own opacity out of the drag image (fading the item itself has no
 * effect), but keeps opacity on anything inside it. So the image is a copy of the item, with its
 * computed styles written onto it, faded inside a plain wrapper that sits off-screen for the moment
 * the image is taken.
 */
const DRAG_OPACITY = 0.25;
function setFaintDragImage(e, el) {
    try {
        const copy = el.cloneNode(true);
        const from = [el, ...el.querySelectorAll('*')];
        const to = [copy, ...copy.querySelectorAll('*')];
        from.forEach((node, i) => {
            const cs = getComputedStyle(node);
            const st = to[i].style;
            for (let j = 0; j < cs.length; j++) st.setProperty(cs[j], cs.getPropertyValue(cs[j]));
            st.transition = 'none';
            st.animation = 'none';
        });
        const r = el.getBoundingClientRect();
        Object.assign(copy.style, { opacity: String(DRAG_OPACITY), margin: '0', position: 'static', width: `${r.width}px`, height: `${r.height}px` });
        const wrap = document.createElement('div');
        Object.assign(wrap.style, { position: 'fixed', left: '-10000px', top: '0', width: `${r.width}px`, height: `${r.height}px`, pointerEvents: 'none' });
        wrap.appendChild(copy);
        document.body.appendChild(wrap);
        e.dataTransfer.setDragImage(wrap, e.clientX - r.left, e.clientY - r.top);
        setTimeout(() => wrap.remove(), 0);
    } catch { /* fall back to the browser's own drag image */ }
}

// Drag to sync
document.addEventListener('dragstart', (e) => {
    const el = e.target.closest?.('[data-ref][draggable="true"]');
    if (!el) return;
    const row = el.classList.contains('row');
    if (row && !inSelection(el)) selectRow(el);
    e.dataTransfer.setData('application/x-metro-ref', row ? refOf(el) : shownRef(el.dataset.ref));
    const inPl = el.dataset.pidx !== undefined && el.closest('#plPane [data-pldrop]');
    if (inPl) e.dataTransfer.setData(PIDX, `${S.playlist}:${placesOf(el).join()}`);
    e.dataTransfer.effectAllowed = inPl ? 'copyMove' : 'copy';
    setFaintDragImage(e, el);
    dragging = true;
    status(S.devs.length ? `drop on ${S.devs.map((d) => d.name).join(', ')}, the disc or the playlist` : 'drop on the disc or the playlist', { hold: 0 });
});
document.addEventListener('dragend', () => {
    dragging = false;
    setTimeout(applyPendingLibrary, 0);
    $$('.drop.over,.drop-on,.ins-before,.ins-after').forEach((d) => d.classList.remove('over', ...INS));
    if (/^drop on/.test($('#syncStatus').textContent)) status(idleStatus(), { hold: 0 });
});
/** Draws a bottom-left icon (data-kind: device, phone or disc) and makes it take drops. */
function wireDrop(d) {
    d.insertAdjacentHTML('afterbegin', '<i class="zi" aria-hidden="true"></i>');
    // The sync animation: a play triangle and the six lights that fly into it (see .sync-glow in app.css).
    const lights = Array.from({ length: 6 }, (_, k) => `<span class="sa-arm" style="--n:${k}"><i class="sa-dot"></i></span>`).join('');
    if (d.dataset.drop !== 'disc') d.insertAdjacentHTML('beforeend', `<span class="sync-glow" aria-hidden="true"><b class="sa-play"></b>${lights}</span>`);
    d.addEventListener('dragover', (e) => {
        if (!e.dataTransfer.types.includes('application/x-metro-ref')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        d.classList.add('over');
        status(d.dataset.drop === 'disc' ? 'add to the burn list' : `sync to ${slotName(d.dataset.drop)}`, { hold: 0 });
    });
    d.addEventListener('dragleave', () => d.classList.remove('over'));
    d.addEventListener('drop', (e) => {
        e.preventDefault();
        d.classList.remove('over');
        const ref = e.dataTransfer.getData('application/x-metro-ref');
        if (ref) dropInto(d.dataset.drop, ref);
    });
}
$$('[data-drop]:not([data-drop="playlist"])').forEach(wireDrop);

// Seek and volume
$('#seek').addEventListener('input', (e) => {
    seeking = true;
    setP(e.target, e.target.value / 1000);
    const len = P.len || cur()?.len || 0;
    $('#tPos').textContent = fmt((e.target.value / 1000) * len);
});
$('#seek').addEventListener('change', (e) => {
    seeking = false;
    const len = P.len || cur()?.len || 0;
    if (len) player.seek((e.target.value / 1000) * len);
});
let volTimer;
$('#vol').addEventListener('input', (e) => {
    store.settings.volume = Number(e.target.value);
    setP(e.target, store.settings.volume / 100);
    if (P.muted) player.setMuted(false);
    player.applyVolume();
    updateTransport();
    clearTimeout(volTimer);
    volTimer = setTimeout(() => saveSettings({ volume: store.settings.volume }), 400);
});
$('#vol').addEventListener('wheel', (e) => {
    e.preventDefault();
    const v = Math.max(0, Math.min(100, Number($('#vol').value) + (e.deltaY < 0 ? 5 : -5)));
    $('#vol').value = v;
    $('#vol').dispatchEvent(new Event('input'));
}, { passive: false });

// Search
let searchTimer;
$('#search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        const q = e.target.value.trim();
        if (q) {
            if (S.pivot !== 'search') nav.push(snap());
            Object.assign(S, { pivot: 'search', search: q, np: false });
            render();
        } else if (S.pivot === 'search') back();
    }, 180);
});

$('#back').addEventListener('click', back);
$('#npBack').addEventListener('click', back);
$('#helpBtn').addEventListener('click', openAbout);
$('#aboutClose').addEventListener('click', closeAbout);
$('#about').addEventListener('click', (e) => { if (e.target.id === 'about') closeAbout(); });
$('#pair').addEventListener('click', (e) => { if (e.target.id === 'pair') closePair(); });
document.addEventListener('mouseup', (e) => { if (e.button === 3) back(); });

// Hover tooltips for stats charts and lists
const tip = $('#tip');
document.addEventListener('mouseover', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (!el) { tip.hidden = true; return; }
    tip.textContent = el.dataset.tip;
    tip.hidden = false;
});
document.addEventListener('mousemove', (e) => {
    if (tip.hidden) return;
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(6, Math.min(e.clientX + 12, innerWidth - r.width - 6))}px`;
    tip.style.top = `${Math.max(6, e.clientY - r.height - 10)}px`;
});
document.addEventListener('mouseleave', () => { tip.hidden = true; });

// ─── main-process events ────────────────────────────────────────────────────
metro.on('library:progress', (p) => {
    S.scanning = !p.finished;
    const n = (x) => (x || 0).toLocaleString();
    // Two parts, each with its own percentage: checking folders (against how many the last scan
    // saw), then reading whatever new music is left once every folder has been checked.
    S.scanText = p.walking
        ? (p.dirsExpected ? `updating collection… ${pct(p.dirs, p.dirsExpected)}` : `updating collection… ${n(p.found)} files`)
            + (p.done ? `  ·  ${n(p.done)} added` : '')
        : p.total ? `adding new music… ${pct(p.done, p.total)}  ·  ${n(p.done)} of ${n(p.total)}` : 'updating collection…';
    if (p.finished) {
        S.scanText = '';
        keepLibrary();
        if (!deviceScanning.size) status(p.total ? 'collection updated' : idleStatus(), { hold: 5000 });
    } else if ((p.total || p.found || p.walking) && !deviceScanning.size && Date.now() - lastError.at > 8000) status(S.scanText, { hold: 0 }); // let an error stay readable
    const info = document.getElementById('scanInfo');
    if (info) info.textContent = scanInfo();
    if (p.finished && !M.songs.length && S.pivot !== 'settings') refreshView();
});
// A long scan sends the collection every few seconds. Redrawing under a drag would drop it,
// and under a text field would wipe what's being typed, so those wait until the drag or edit ends.
// The changes themselves are taken in straight away (mergeLibrary); only the rebuild waits.
let pendingLibrary = false, dragging = false;
let libReady = false; // false until boot has the collection (built or kept)
let bootReplied = false; // what the main process sent before its boot answer is in that answer
let recordsP = null; // asking for the whole collection (fetchRecords)
let libCode = null; // codeKey() of this window's code (libcache.js)
const editingInView = () => document.activeElement?.matches?.('#view input:not([type=range]):not([type=checkbox]), #view textarea');
function applyLibrary() {
    pendingLibrary = false;
    const top = $('#view').scrollTop;
    buildLibrary(sentSnapshot());
    refreshView();
    $('#view').scrollTop = top;
    if (S.np) updateNP(true);
    queueThumbs();
    keepLibrary();
}
const applyPendingLibrary = () => { if (pendingLibrary && libReady && !dragging && !editingInView()) applyLibrary(); };
function libraryChanged() {
    if (!libReady || dragging || editingInView()) pendingLibrary = true;
    else applyLibrary();
}

/**
 * A window that started from its kept collection has no records to apply a scan's changes to, so
 * the first change asks for the whole collection once. Updates sent while it's on its way are
 * already in it.
 */
function fetchRecords() {
    recordsP ||= metro.libraryFull().then(
        (msg) => { recordsP = null; mergeLibrary(msg); libraryChanged(); },
        (err) => { recordsP = null; throw err; },
    );
    return recordsP;
}

metro.on('library:changed', (msg) => {
    if (!bootReplied || recordsP) return;
    const any = msg.removed?.length || ['tracks', 'books', 'videos', 'pictures', 'podcasts'].some((k) => msg[k]?.length);
    if (!hasRecords() && any) { fetchRecords().catch((err) => showError(err.message)); return; }
    if (mergeLibrary(msg)) libraryChanged();
});

/**
 * Keeps the built collection for the next start-up (libcache.js), once things are quiet: not
 * during a scan, and only when it isn't already kept. Storing it takes the window a moment.
 */
let keepTimer = 0;
function keepLibrary(delay = 5000) {
    clearTimeout(keepTimer);
    keepTimer = setTimeout(() => {
        const kept = keptPointer();
        if (S.scanning || !M.key || !libCode || (kept?.key === M.key && kept?.code === libCode)) return;
        const keep = () => writeKept(keptLibrary(), libCode).catch((err) => console.warn('[libcache] write:', err));
        if (window.requestIdleCallback) requestIdleCallback(keep, { timeout: 10000 }); else keep();
    }, delay);
}

/** The collection at start-up: the kept one when the main process says it's still right, else built. */
async function startLibrary(msg, keptP) {
    mergeLibrary(msg);
    if (msg.cached) {
        const k = await keptP;
        if (recordsP) await recordsP; // a scan changed something meanwhile: built from the records below
        else if (k && k.key === msg.key && k.code === libCode) useKept(k);
        else await fetchRecords();
    } else pendingLibrary = true;
    if (pendingLibrary) { pendingLibrary = false; buildLibrary(sentSnapshot()); }
    libReady = true;
    keepLibrary();
}
document.addEventListener('focusout', () => setTimeout(applyPendingLibrary, 0));
metro.on('podcasts:changed', (list) => {
    buildPodcasts(list);
    if (((S.pivot === 'collection' && S.sub === 'podcasts') || inDevicePods()) && !dragging && !document.activeElement?.closest?.('#podForm')) refreshView();
});
metro.on('win:compact', (on) => {
    if (on === S.compact) return;
    S.compact = on;
    document.body.classList.toggle('compact', on);
    $('#mini').hidden = !on;
});

// ─── errors ─────────────────────────────────────────────────────────────────
// Errors from the main process or this page show in the status bar; the app
// keeps going. IPC errors arrive as "Error invoking remote method 'x': Error: …".
let lastError = { text: '', at: 0 };
function showError(text) {
    const clean = String(text || 'unknown error').replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(\w*Error):\s*/, '');
    const now = Date.now();
    if (clean === lastError.text && now - lastError.at < 5000) return;
    lastError = { text: clean, at: now };
    status(clean, { hold: 12000 });
}
metro.on('app:error', showError);
metro.on('update:changed', (u) => {
    store.update = u;
    fillUpdate();
    if (u.state === 'ready') status('Update ready');
});
addEventListener('error', (e) => { console.error(e.error || e.message); showError(`Something went wrong: ${e.message}`); });
addEventListener('unhandledrejection', (e) => {
    console.error(e.reason);
    showError(`Something went wrong: ${e.reason?.message || e.reason}`);
});

// ─── boot ───────────────────────────────────────────────────────────────────
async function boot() {
    libCode = await codeKey().catch(() => null);
    const kept = keptPointer();
    const have = kept && libCode && kept.code === libCode ? kept.key : null;
    const keptP = have ? readKept() : null; // read while the main process checks the key
    const data = await metro.boot({ libraryKey: have });
    bootReplied = true;
    Object.assign(store, data.state);
    for (const k of ['ratings', 'playCounts', 'positions', 'books']) if (!store[k] || typeof store[k] !== 'object') store[k] = {};
    for (const k of ['pins', 'history', 'burn', 'playlists']) if (!Array.isArray(store[k])) store[k] = [];
    if (!store.localPlayed || typeof store.localPlayed !== 'object') store.localPlayed = {};
    store.playlists = store.playlists.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.ids));
    for (const p of store.playlists) if (!Number.isFinite(p.modified)) p.modified = 0;
    store.stats = normalizeStats(store.stats);
    setSynced(data.synced);
    for (const d of data.downloads) S.downloads[d.id] = { done: d.done, total: d.total };
    await startLibrary(data.library, keptP);
    buildPodcasts(data.podcasts);
    S.scanning = data.library.scanning;

    $('#back').innerHTML = I.back;
    $('#npBack').innerHTML = I.back;
    $('#searchIco').innerHTML = I.search;
    $$('.wc[data-act="compact"]').forEach((b) => { b.innerHTML = I.compact; });
    $$('.wc[data-win="minimize"]').forEach((b) => { b.innerHTML = I.min; });
    $$('.wc.close').forEach((b) => { b.innerHTML = I.close; });
    $$('.mini .expand')[0].innerHTML = I.expand;
    $$('.mini .expand')[1].innerHTML = I.close;
    $('#shuffleBtn').innerHTML = ZI.shuffle;
    $('#repeatBtn').innerHTML = ZI.repeat;
    $('#listBtn').innerHTML = ZI.list;
    $('#npExit').innerHTML = ZI.close;
    $('#eqBtn').innerHTML = ZI.eq;
    $$('[data-act="prev"]').forEach((b) => { b.innerHTML = b.classList.contains('zt-btn') ? ZI.back : I.prev; });
    $$('[data-act="next"]').forEach((b) => { b.innerHTML = b.classList.contains('zt-btn') ? ZI.forward : I.next; });
    setWinState({ maximized: data.maximized });

    $('#vol').value = store.settings.volume ?? 70;
    setP($('#vol'), $('#vol').value / 100);
    player.attachVideo($('#npVideoEl'));
    player.restore(store.session, get);

    store.version = await metro.version().catch(() => '');
    store.update = await metro.updateInfo().catch(() => null);
    const start = store.settings.startView;
    if (start === 'quickplay' || start === 'social') Object.assign(S, { pivot: start, sub: '' });
    applyAccent();
    startAurora($('#aurora'), () => { const a = accent(); return { a: a.a, b: a.b }; });
    render();
    updateTransport();
    updateBadges();
    initPlaylists({
        status, showPlaylist,
        refresh: (full = false) => { if (inPlaylists() && !S.np) (full ? renderView : refreshView)(); },
        enqueue: (items) => { player.enqueue(items); status(`${plural(items.length, 'item')} added to now playing`); },
        playing: () => Boolean(cur()),
    });
    loadDevices();
    if (S.scanning) status('updating collection…', { hold: 0 });
    queueThumbs();
}

boot().catch((err) => {
    console.error(err);
    document.body.innerHTML = `<p style="padding:32px;font:14px sans-serif">Metro Player couldn’t start: ${esc(err.message)}</p>`;
});
