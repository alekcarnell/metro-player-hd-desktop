'use strict';
// Metro Player main process: window, app:// and media:// protocols, IPC.

const { app, BrowserWindow, Menu, ipcMain, dialog, protocol, session, nativeTheme, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { Readable } = require('stream');
const { JsonStore } = require('./store');
const { Library } = require('./library');
const Libraries = require('./libraries');
const { Podcasts } = require('./podcasts');
const { Downloads } = require('./downloads');
const { Devices, SYNC_KINDS, SLOTS, matchFiles } = require('./devices');
const { WirelessSync } = require('./wireless');
const { safeJoin, mimeFor, parseRange, idFor } = require('./paths');
const { cleanPlaylists, buildM3u8 } = require('./playlists');
const { isPrivateHost } = require('./netguard');
const { Updates } = require('./updates');

if (process.env.METRO_USER_DATA) app.setPath('userData', process.env.METRO_USER_DATA);

const APP_HOST = 'metro';
const APP_ORIGIN = `app://${APP_HOST}`;
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const FONT_DIR = path.join(path.dirname(require.resolve('@fontsource/open-sans/package.json')), 'files');
const ICON = path.join(__dirname, '..', '..', 'build', 'icon.png');
const NORMAL_MIN = { width: 820, height: 560 };
const COMPACT = { width: 440, height: 112 };

const DEFAULT_SETTINGS = {
    accent: 'magenta', ribbons: true, theme: 'system', djRelated: true, resumePodcasts: true,
    watch: true, volume: 70, albumSort: 'added', bookSpeed: 1,
    artistSort: 'az', genreSort: 'az', songSort: 'album', songPaneWidth: 0, playlistPaneWidth: 0, bgArt: 'ribbons',
    startView: 'collection', playSounds: true, miniOnTop: false, hiddenWarnings: [],
    activePlaylist: '', // Zune's "active playlist": what a drop on the playlist icon goes to
};
const SETTING_TYPES = {
    accent: 'string', ribbons: 'boolean', theme: 'string', djRelated: 'boolean', resumePodcasts: 'boolean',
    watch: 'boolean', volume: 'number', albumSort: 'string', bookSpeed: 'number',
    artistSort: 'string', genreSort: 'string', songSort: 'string', songPaneWidth: 'number', playlistPaneWidth: 'number', bgArt: 'string',
    startView: 'string', playSounds: 'boolean', miniOnTop: 'boolean', hiddenWarnings: 'object',
    activePlaylist: 'string',
};
// Renderer-owned state the main process only stores.
const STATE_KEYS = new Set(['ratings', 'pins', 'history', 'playCounts', 'positions', 'burn', 'session', 'stats', 'playlists', 'quickplay', 'books', 'localPlayed']);

protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);
Menu.setApplicationMenu(null);

let state, library, podcasts, downloads, devices, wireless, updates, win;
let afterBoot = () => {}; // set at start-up: starts the library's first check once the window has booted
const STARTUP_SCAN_AFTER_BOOT_MS = 2000;
const STARTUP_SCAN_LATEST_MS = 10000;
let compactFrom = null; // window bounds to return to when leaving compact mode

const notFound = () => new Response('not found', { status: 404 });

function send(channel, data) {
    try {
        if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, data);
    } catch (err) {
        console.error(`[main] couldn't send ${channel}:`, err.message);
    }
}

// ─── Crash resilience ───────────────────────────────────────────────────────
// Anything that goes wrong is logged and shown in the status bar; the app keeps
// running. Repeated identical errors are only shown once every few seconds.

let lastReport = { text: '', at: 0 };
function report(context, err) {
    const msg = String(err?.message || err || 'unknown error').split('\n')[0].slice(0, 300);
    console.error(`[main] ${context}:`, err);
    const text = `${context}: ${msg}`;
    const now = Date.now();
    if (text === lastReport.text && now - lastReport.at < 5000) return;
    lastReport = { text, at: now };
    send('app:error', text);
}

process.on('uncaughtException', (err) => report('Something went wrong', err));
process.on('unhandledRejection', (err) => report('Something went wrong', err));

// ─── Files over custom protocols, with Range support for seeking ────────────

async function serveLocal(file, request, { cache = false } = {}) {
    let st;
    try { st = await fsp.stat(file); } catch { return notFound(); }
    if (!st.isFile()) return notFound();
    const headers = {
        'Content-Type': mimeFor(file),
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': APP_ORIGIN,
        'X-Content-Type-Options': 'nosniff',
    };
    if (cache) headers['Cache-Control'] = 'max-age=31536000, immutable';
    const rangeHeader = request.headers.get('range');
    if (rangeHeader) {
        const r = parseRange(rangeHeader, st.size);
        if (!r) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } });
        headers['Content-Range'] = `bytes ${r.start}-${r.end}/${st.size}`;
        headers['Content-Length'] = String(r.end - r.start + 1);
        return new Response(Readable.toWeb(fs.createReadStream(file, { start: r.start, end: r.end })), { status: 206, headers });
    }
    headers['Content-Length'] = String(st.size);
    return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers });
}

const resolveHost = async (name) => (await session.defaultSession.resolveHost(name)).endpoints.map((e) => e.address);

/**
 * Podcast requests go through sessions of their own, which keep no cookies. A feed from the
 * internet can name any address for its picture and episodes (or redirect to one), so its session
 * refuses this computer and the home network: a feed mustn't be able to call the router. A feed
 * that is itself on the home network, like a home media server's, may use either.
 */
function podcastSession(lan) {
    const ses = session.fromPartition(lan ? 'podcasts-lan' : 'podcasts');
    if (!lan && !ses.guarded) {
        ses.guarded = true;
        // Called for redirects too.
        ses.webRequest.onBeforeRequest((details, cb) => {
            const { protocol: scheme, hostname } = new URL(details.url);
            if (scheme !== 'http:' && scheme !== 'https:') { cb({ cancel: true }); return; }
            isPrivateHost(hostname, resolveHost).then((no) => cb({ cancel: no }), () => cb({ cancel: true }));
        });
    }
    return ses;
}

/** Fetches an address that came out of the feed at `from` (the feed's own address for the feed itself). */
async function podcastFetch(url, options, from) {
    const lan = await isPrivateHost(new URL(from).hostname, resolveHost);
    return podcastSession(lan).fetch(url, { ...options, credentials: 'omit' });
}

async function proxyEpisode(url, request, feedUrl) {
    const headers = {};
    const range = request.headers.get('range');
    if (range) headers.Range = range;
    try {
        const res = await podcastFetch(url, { headers }, feedUrl);
        const out = new Headers({ 'Access-Control-Allow-Origin': APP_ORIGIN, 'X-Content-Type-Options': 'nosniff' });
        const type = res.headers.get('content-type') || '';
        out.set('content-type', /^(audio|video)\/[\w.+-]+/i.test(type) ? type : 'application/octet-stream'); // never a page
        for (const k of ['content-length', 'content-range', 'accept-ranges']) {
            const v = res.headers.get(k);
            if (v) out.set(k, v);
        }
        return new Response(res.body, { status: res.status, headers: out });
    } catch {
        return new Response('offline', { status: 502 });
    }
}

function registerProtocols() {
    protocol.handle('app', (request) => {
        const url = new URL(request.url);
        if (url.host !== APP_HOST) return notFound();
        let p;
        try { p = decodeURIComponent(url.pathname); } catch { return new Response('bad request', { status: 400 }); }
        if (p === '/' || p === '') p = '/index.html';
        if (p.startsWith('/fonts/')) {
            const f = safeJoin(FONT_DIR, p.slice('/fonts/'.length));
            return f ? serveLocal(f, request, { cache: true }) : notFound();
        }
        const f = safeJoin(RENDERER_DIR, p.slice(1));
        return f ? serveLocal(f, request) : notFound();
    });

    // Only ids the library or podcast list already knows are served, so the
    // renderer can't ask for arbitrary files.
    protocol.handle('media', async (request) => {
        try { return await serveMedia(request); } catch (err) {
            console.error('[media]', request.url, err);
            return new Response('error', { status: 500 });
        }
    });
}

async function serveMedia(request) {
    const url = new URL(request.url);
    if (url.host !== 'lib') return notFound();
    const [, kind, a = '', b = '', c = ''] = url.pathname.split('/').map((s) => { try { return decodeURIComponent(s); } catch { return ''; } });
    switch (kind) {
    case 'track':
    case 'book':
    case 'video':
    case 'picture': {
        const p = library.pathFor(a, kind);
        return p ? serveLocal(p, request) : notFound();
    }
    case 'art': {
        const p = library.artPath(a);
        return p ? serveLocal(p, request, { cache: true }) : notFound();
    }
    case 'artthumb': {
        const p = await library.artThumb(a).catch(() => library.artPath(a));
        return p ? serveLocal(p, request, { cache: true }) : notFound();
    }
    case 'thumb': {
        const p = await library.pictureThumb(a).catch(() => null);
        return p ? serveLocal(p, request, { cache: true }) : notFound();
    }
    case 'episode': {
        // c: the downloaded file's id. Without it the episode streams, also when it was downloaded meanwhile:
        // the two can differ (ads put in per download), and a player asks for the rest of what it started.
        const saved = c && podcasts.savedPath(a, b);
        if (saved && await fsp.access(saved).then(() => true, () => false)) return serveLocal(saved, request);
        const target = podcasts.enclosure(a, b);
        return target ? proxyEpisode(target, request, podcasts.find(a).url) : notFound();
    }
    default:
        return notFound();
    }
}

// ─── Window ─────────────────────────────────────────────────────────────────

function createWindow() {
    const b = state.data.bounds || {};
    win = new BrowserWindow({
        width: b.width || 1280,
        height: b.height || 800,
        x: Number.isFinite(b.x) ? b.x : undefined,
        y: Number.isFinite(b.y) ? b.y : undefined,
        minWidth: NORMAL_MIN.width,
        minHeight: NORMAL_MIN.height,
        title: 'Metro Player',
        frame: false, // the page draws its own chrome, like the original
        show: false,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#111012' : '#fbfafb',
        icon: fs.existsSync(ICON) ? ICON : undefined,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            preload: path.join(__dirname, '..', 'preload', 'preload.js'),
            autoplayPolicy: 'no-user-gesture-required',
            offscreen: Boolean(process.env.METRO_OFFSCREEN), // smoke test only
        },
    });
    if (b.maximized) win.maximize();
    win.once('ready-to-show', () => { if (!process.env.METRO_HIDDEN) win.show(); });

    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https:\/\//i.test(url)) shell.openExternal(url);
        return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, navUrl) => {
        let u = null;
        try { u = new URL(navUrl); } catch { /* malformed: block */ }
        if (!u || u.protocol !== 'app:' || u.host !== APP_HOST) e.preventDefault();
    });
    const sess = win.webContents.session;
    sess.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen'));
    sess.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen');

    win.webContents.on('before-input-event', (e, input) => {
        if (input.type !== 'keyDown') return;
        const key = input.key.toLowerCase();
        if (key === 'f5' || (input.control && !input.shift && key === 'r')) { e.preventDefault(); win.webContents.reload(); }
        if (input.control && input.shift && key === 'i') { e.preventDefault(); win.webContents.toggleDevTools(); }
    });
    for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
        win.on(ev, () => send('win:state', { maximized: win.isMaximized(), fullscreen: win.isFullScreen() }));
    }
    // If the page crashes (out of memory, GPU fault), reload it rather than leave a
    // blank window, then say what happened. Give up after three crashes a minute.
    let crashes = [];
    let pendingError = null;
    win.webContents.on('render-process-gone', (_e, details) => {
        if (details.reason === 'clean-exit' || win.isDestroyed()) return;
        console.error('[main] renderer gone:', details);
        const now = Date.now();
        crashes = crashes.filter((t) => now - t < 60000).concat(now);
        if (crashes.length > 3) {
            dialog.showErrorBox('Metro Player', `The window keeps crashing (${details.reason}). Restart Metro Player to try again.`);
            return;
        }
        pendingError = `The window stopped unexpectedly (${details.reason}) and was reloaded.`;
        win.loadURL(`${APP_ORIGIN}/index.html`);
    });
    win.webContents.on('did-finish-load', () => {
        if (pendingError) { send('app:error', pendingError); pendingError = null; }
    });
    win.on('unresponsive', () => console.warn('[main] window not responding'));

    win.on('close', () => {
        state.data.bounds = compactFrom
            ? { ...compactFrom.bounds, maximized: compactFrom.maximized }
            : { ...win.getNormalBounds(), maximized: win.isMaximized() };
        state.flush();
    });
    win.loadURL(`${APP_ORIGIN}/index.html`);
}

function setCompact(on) {
    if (on && !compactFrom) {
        compactFrom = { bounds: win.getNormalBounds(), maximized: win.isMaximized() };
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        win.setMinimumSize(320, 100);
        const { x, y } = win.getBounds();
        win.setBounds({ x, y, width: COMPACT.width, height: COMPACT.height });
        win.setResizable(false);
        win.setMaximizable(false);
        if (state.data.settings.miniOnTop) win.setAlwaysOnTop(true);
    } else if (!on && compactFrom) {
        win.setAlwaysOnTop(false);
        win.setResizable(true);
        win.setMaximizable(true);
        win.setMinimumSize(NORMAL_MIN.width, NORMAL_MIN.height);
        win.setBounds(compactFrom.bounds);
        if (compactFrom.maximized) win.maximize();
        compactFrom = null;
    }
    send('win:compact', Boolean(compactFrom));
}

function applyTheme() {
    const t = state.data.settings.theme;
    nativeTheme.themeSource = ['light', 'dark', 'system'].includes(t) ? t : 'system';
}

// ─── IPC ────────────────────────────────────────────────────────────────────

const idList = (ids) => (Array.isArray(ids) ? ids.filter((x) => typeof x === 'string').slice(0, 50000) : []);
const validSlot = (slot) => Object.hasOwn(SLOTS, slot);
/**
 * What's on each device: USB slots plus a 'wifi:<id>' slot for each phone paired over Wi-Fi.
 * A phone linked to a USB slot is the same device, so its songs are listed under the slot.
 */
function syncedMap() {
    const out = devices.syncedMap();
    for (const [key, ids] of Object.entries(wireless ? wireless.syncedMap() : {})) {
        const slot = Object.keys(SLOTS).find((s) => devices.get(s)?.wifi === key.slice('wifi:'.length));
        if (slot) out[slot] = [...new Set([...(out[slot] || []), ...ids])];
        else out[key] = ids;
    }
    return out;
}

/** Links USB slots to paired phones by name; see Devices.autoLink. */
const autoLink = () => Boolean(wireless) && devices.autoLink(wireless.store.data.phones);

/** A device key ('phone', 'wifi:<id>') as its USB slot, when that has one, and its paired phone's id. */
function deviceParts(key) {
    if (validSlot(key)) return { slot: devices.get(key) ? key : null, phoneId: devices.get(key)?.wifi || null };
    return { slot: null, phoneId: typeof key === 'string' && key.startsWith('wifi:') ? key.slice('wifi:'.length) : null };
}

const usbConnected = async (slot) => Boolean(slot) && fsp.access(devices.get(slot).path).then(() => true, () => false);

/** The playlists on a device, however they got there: [{ id, name, ids }], ids null when its songs aren't known. */
function playlistsOn(key) {
    const { slot, phoneId } = deviceParts(key);
    const out = slot ? devices.playlistSongs(slot) : [];
    for (const p of phoneId ? wireless.playlistSongs(phoneId) : []) {
        const same = out.find((o) => (p.id ? o.id === p.id : o.name === p.name));
        if (!same) out.push(p);
        else same.ids ||= p.ids;
    }
    return out;
}

/**
 * Deletes songs and audiobook files from a device: over USB when it's connected that way, and over Wi-Fi otherwise or
 * for files outside the USB folder. Returns { deleted, failed }, how many.
 */
async function deleteFrom(key, ids) {
    const { slot, phoneId } = deviceParts(key);
    const wifi = Boolean(phoneId) && wireless.isConnected(phoneId);
    const usb = await usbConnected(slot);
    if (!usb && !wifi) throw new Error('The device isn’t connected.');
    let deleted = 0, failed = 0, rest = ids;
    if (usb) {
        library.hold(); // see scanDevice
        const r = await devices.remove(slot, ids).finally(() => library.release());
        deleted = r.deleted.length;
        failed = r.failed.length;
        rest = r.missing;
        if (phoneId) {
            wireless.forgetSynced(phoneId, r.deleted);
            wireless.requestInventory(phoneId); // copies outside the USB folder may still be there
        }
    }
    if (rest.length && wifi) {
        const r = await wireless.remove(phoneId, rest);
        deleted += r.deleted.length;
        failed += r.failed.length;
        // The same files as last seen over USB.
        const gone = new Set(r.files.map((f) => `${path.posix.basename(f.path)}|${f.size}`));
        if (slot) devices.dropFiles(slot, (rel, f) => gone.has(`${path.basename(rel)}|${f.size}`));
    } else failed += rest.length;
    return { deleted, failed };
}

/** Matches what's already on a device to the collection, reporting progress as 'device:scan' events. */
async function scanDevice(slot, { full = false } = {}) {
    const running = Boolean(devices.scans[slot]);
    library.hold(); // the collection scan waits: see Library.hold
    const r = await devices.scan(slot, (p) => send('device:scan', { slot, ...p }), { full })
        .catch((err) => { console.warn('[devices] scan failed:', err.message); return null; })
        .finally(() => library.release());
    if (!running) {
        send('device:synced', syncedMap());
        send('device:scan', { slot, finished: true, ...r });
    }
    return r;
}

/** Calls from anything but the app's own page are refused. There's nowhere else for one to come from; this is in case. */
function fromApp(e) {
    const f = e.senderFrame;
    return Boolean(f) && e.sender === win?.webContents && f === e.sender.mainFrame && f.url.startsWith(`${APP_ORIGIN}/`);
}

function registerIpc() {
    const handle = (channel, fn) => ipcMain.handle(channel, (e, ...args) => {
        if (!fromApp(e)) throw new Error('Not allowed.');
        return fn(e, ...args);
    });
    // have: the key of the collection the window kept from last time (see Library.forWindow).
    const bootData = (opts) => ({
        library: library.forWindow({ full: true, have: typeof opts?.libraryKey === 'string' ? opts.libraryKey : null }),
        podcasts: podcasts.list(),
        downloads: downloads.state(),
        state: {
            ratings: state.data.ratings, pins: state.data.pins, history: state.data.history,
            playCounts: state.data.playCounts, positions: state.data.positions, burn: state.data.burn, stats: state.data.stats,
            playlists: state.data.playlists, quickplay: state.data.quickplay, books: state.data.books, libraries: state.data.libraries, localPlayed: state.data.localPlayed,
            session: state.data.session, settings: state.data.settings,
        },
        synced: syncedMap(),
        maximized: win.isMaximized(),
        platform: process.platform,
    });
    handle('boot', (_e, opts) => {
        afterBoot();
        return bootData(opts);
    });

    handle('state:set', (_e, patch) => {
        if (!patch || typeof patch !== 'object') return false;
        for (const [k, v] of Object.entries(patch)) {
            if (STATE_KEYS.has(k) && (v === null || typeof v === 'object')) state.data[k] = v;
        }
        state.save();
        return true;
    });

    handle('settings:set', (_e, patch) => {
        const s = state.data.settings;
        if (patch && typeof patch === 'object') {
            for (const [k, v] of Object.entries(patch)) {
                if (!SETTING_TYPES[k] || typeof v !== SETTING_TYPES[k] || v === null) continue;
                if (k === 'hiddenWarnings') { if (Array.isArray(v)) s[k] = v.filter((x) => typeof x === 'string'); continue; }
                s[k] = v;
            }
            if ('theme' in patch) applyTheme();
            if ('miniOnTop' in patch) win?.setAlwaysOnTop(Boolean(compactFrom && s.miniOnTop));
            if ('watch' in patch) library.watch(s.watch);
            state.save();
        }
        return s;
    });

    handle('library:rescan', () => { library.scan(); return true; });

    // Library locations (see libraries.js). Each call answers with the libraries as they now are.
    const LIB_TITLES = { music: 'Music', videos: 'Videos', pictures: 'Pictures', podcasts: 'Podcasts', audiobooks: 'Audiobooks' };
    handle('libraries:choose', async (_e, type) => {
        const lib = state.data.libraries;
        if (!Libraries.TYPES.includes(type)) return lib;
        try {
            const r = await dialog.showOpenDialog(win, {
                title: LIB_TITLES[type], buttonLabel: lib.separate ? 'Add folder' : 'Use this folder',
                defaultPath: lib[type][0], properties: ['openDirectory', 'createDirectory'],
            });
            const p = r.filePaths?.[0];
            if (!r.canceled && p && !lib[type].includes(p)) {
                const old = lib[type].slice();
                Libraries.setLocation(lib, type, p);
                librariesChanged([p, ...old.filter((f) => !lib[type].includes(f))]);
            }
        } catch (err) {
            report('Couldn’t use that folder', err);
        }
        return state.data.libraries;
    });
    handle('libraries:remove', (_e, type, p) => {
        const lib = state.data.libraries;
        if (lib[type]?.includes(p)) { Libraries.removeLocation(lib, type, p); librariesChanged([p]); }
        return lib;
    });
    handle('libraries:separate', (_e, on) => {
        const lib = state.data.libraries;
        if (on) { lib.separate = true; state.save(); return lib; }
        const dropped = Libraries.TYPES.flatMap((t) => lib[t].slice(1));
        Libraries.align(lib);
        librariesChanged(dropped);
        return lib;
    });
    handle('app:version', () => require('../../package.json').version);
    handle('update:info', () => updates.info());
    handle('update:check', () => updates.check());
    handle('update:download', () => updates.download());
    handle('update:restart', () => updates.restart());

    handle('video:info', (_e, id, info) => {
        const prefix = 'data:image/jpeg;base64,';
        let jpeg = null;
        if (typeof info?.thumb === 'string' && info.thumb.startsWith(prefix) && info.thumb.length < 3e6) {
            jpeg = Buffer.from(info.thumb.slice(prefix.length), 'base64');
        }
        return library.setVideoInfo(String(id), { duration: Number(info?.duration), jpeg, failed: Boolean(info?.failed) });
    });

    handle('podcast:subscribe', async (_e, url) => {
        try { const f = await podcasts.subscribe(String(url || '')); return { ok: true, id: f.id, title: f.title }; }
        catch (err) { return { ok: false, error: err.message }; }
    });
    handle('podcast:refresh', (_e, id) => podcasts.refresh(typeof id === 'string' ? id : undefined));
    handle('podcast:remove', (_e, id) => podcasts.remove(String(id)));
    handle('podcast:played', (_e, epId, played) => podcasts.setPlayed(String(epId), Boolean(played)));

    // Episodes saved as files (see downloads.js).
    handle('podcast:download', async (_e, feedId, epId) => {
        try { return { ok: true, id: await downloads.start(String(feedId), String(epId)) }; }
        catch (err) { return { ok: false, canceled: err.canceled === true, error: err.message }; }
    });
    handle('podcast:stop', (_e, feedId, epId) => downloads.cancel(String(feedId), String(epId)));
    handle('podcast:delete', async (_e, feedId, epId) => {
        try { return { ok: await downloads.remove(String(feedId), String(epId)) }; }
        catch (err) { console.warn('[podcasts] delete:', err.message); return { ok: false, error: 'The episode couldn’t be deleted.' }; }
    });

    // Everything, for a window that started from its kept collection and now needs the records (a scan changed something).
    handle('library:full', () => library.forWindow({ full: true }));
    handle('device:info', (_e, slot) => (validSlot(slot) ? devices.info(slot) : null));
    handle('device:choose', async (_e, slot) => {
        if (!validSlot(slot)) return null;
        const r = await dialog.showOpenDialog(win, {
            title: slot === 'device' ? 'Choose the folder on your player' : 'Choose the folder on your phone',
            buttonLabel: 'Use this folder',
            properties: ['openDirectory', 'createDirectory'],
        });
        if (!r.canceled && r.filePaths?.[0]) {
            devices.set(slot, r.filePaths[0]);
            autoLink();
            send('device:synced', syncedMap());
            scanDevice(slot); // it may already hold music
        }
        return devices.info(slot);
    });
    handle('device:forget', (_e, slot) => { if (validSlot(slot)) { devices.forget(slot); send('device:synced', syncedMap()); } return validSlot(slot) ? devices.info(slot) : null; });
    handle('device:link', (_e, slot, phoneId) => {
        if (!validSlot(slot) || !devices.get(slot)) return null;
        const phones = wireless.store.data.phones;
        if (phoneId !== null && !phones.some((p) => p.id === phoneId)) return null;
        // One phone belongs to one slot.
        if (phoneId) for (const s of Object.keys(SLOTS)) if (s !== slot && devices.get(s)?.wifi === phoneId) devices.link(s, null);
        devices.link(slot, phoneId);
        send('device:synced', syncedMap());
        send('wireless:changed', wireless.info());
        return devices.info(slot);
    });
    handle('device:scan', (_e, slot, full) => (validSlot(slot) ? scanDevice(slot, { full: full === true }) : null));
    handle('device:sync', async (_e, slot, ids, playlists) => {
        if (!validSlot(slot)) return { ok: false, error: 'Unknown device.' };
        try {
            library.hold();
            const res = await devices.sync(slot, idList(ids), (p) => send('device:progress', { slot, ...p }), cleanPlaylists(playlists))
                .finally(() => library.release());
            send('device:synced', syncedMap());
            return { ok: true, ...res };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    });

    handle('device:playlists', (_e, key) => playlistsOn(key));
    handle('device:delete', async (_e, key, ids) => {
        try {
            return { ok: true, ...await deleteFrom(key, [...new Set(idList(ids))]) };
        } catch (err) {
            return { ok: false, error: err.message };
        } finally {
            send('device:synced', syncedMap());
        }
    });

    // Wireless sync: pairing phones that run Metro Player (see wireless.js).
    handle('wireless:info', () => wireless.info());
    handle('wireless:enable', async (_e, on) => {
        try { return await wireless.setEnabled(on === true); } catch (err) { report('Wireless sync couldn’t start', err); return wireless.info(); }
    });
    handle('wireless:pair', () => {
        try { return wireless.openPairing(); } catch (err) { return { error: err.message }; }
    });
    handle('wireless:unpair', () => { wireless.closePairing(); return true; });
    handle('wireless:forget', (_e, id) => (typeof id === 'string' ? wireless.forget(id) : false));
    handle('wireless:scan', (_e, id) => (typeof id === 'string' ? wireless.requestInventory(id) : false));
    handle('wireless:queue', (_e, phoneId, ids, playlists) => {
        try { return { ok: true, ...wireless.queue(String(phoneId), idList(ids), cleanPlaylists(playlists)) }; } catch (err) { return { ok: false, error: err.message }; }
    });

    handle('playlist:save', async (_e, ids) => {
        const rows = idList(ids).map((id) => [library.pathFor(id, 'track'), library.recordFor(id)]).filter(([p]) => p);
        if (!rows.length) return { ok: false, error: 'The burn list is empty.' };
        let dir = app.getPath('home');
        try { dir = app.getPath('music'); } catch { /* no music folder */ }
        const r = await dialog.showSaveDialog(win, {
            title: 'Save the burn list as a playlist',
            defaultPath: path.join(dir, 'Burn list.m3u8'),
            filters: [{ name: 'Playlist', extensions: ['m3u8', 'm3u'] }],
        });
        if (r.canceled || !r.filePath) return { ok: false, canceled: true };
        const body = buildM3u8({ name: 'Burn list' }, rows.map(([p, rec]) => ({ path: p, duration: rec.duration, artist: rec.artist, title: rec.title })));
        await fsp.writeFile(r.filePath, body, 'utf8');
        return { ok: true, file: path.basename(r.filePath) };
    });

    handle('file:show', (_e, id) => {
        const p = library.pathFor(String(id));
        if (p) shell.showItemInFolder(p);
        return Boolean(p);
    });

    ipcMain.on('win', (e, action, arg) => {
        if (!win || !fromApp(e)) return;
        if (action === 'minimize') win.minimize();
        else if (action === 'maximize') { if (compactFrom) return; win.isMaximized() ? win.unmaximize() : win.maximize(); }
        else if (action === 'close') win.close();
        else if (action === 'compact') setCompact(Boolean(arg));
        else if (action === 'fullscreen') { if (!compactFrom) win.setFullScreen(Boolean(arg)); }
    });
}

// ─── Startup ────────────────────────────────────────────────────────────────

/**
 * After a library location was added or removed: saves, then reads again only the collection
 * folders that hold or sit inside the changed ones, where files may have joined, left or changed
 * kind. Files under folders no longer in the collection leave it (see Library.runScan).
 */
function librariesChanged(changed) {
    state.save();
    const inside = (a, b) => a === b || a.startsWith(b + path.sep);
    library.reclassify();
    library.watch(state.data.settings.watch);
    const roots = Libraries.roots(state.data.libraries).filter((r) => changed.some((p) => inside(r, p) || inside(p, r)));
    library.scan({ full: false, roots });
}

/** The folder downloaded episodes go in: the podcasts library's first, or a Podcasts folder made in the home folder. */
async function podcastsFolder() {
    const lib = state.data.libraries;
    if (lib.podcasts.length) {
        // Not made again when it's missing: it may be on a drive that isn't connected.
        await fsp.access(lib.podcasts[0]).catch(() => { throw new Error('The Podcasts folder isn’t available.'); });
        return lib.podcasts[0];
    }
    const dir = path.join(app.getPath('home'), 'Podcasts');
    await fsp.mkdir(dir, { recursive: true });
    if (!lib.podcasts.length) {
        Libraries.setLocation(lib, 'podcasts', dir);
        librariesChanged([dir]);
        send('libraries:changed', lib);
    }
    return dir;
}

/** First run, or settings from before libraries: see Libraries.migrate. */
function startingLibraries(data) {
    if (process.env.METRO_FOLDERS) {
        return Libraries.migrate({ folders: process.env.METRO_FOLDERS.split(path.delimiter).filter(Boolean) });
    }
    const sys = {};
    for (const t of ['music', 'videos', 'pictures']) { try { sys[t] = app.getPath(t); } catch { /* none */ } }
    const home = app.getPath('home');
    const exists = (p) => p && fs.existsSync(p);
    const folders = Array.isArray(data.folders) ? data.folders : Object.values(sys).filter(exists);
    const bookFolders = Array.isArray(data.bookFolders) ? data.bookFolders : [path.join(home, 'Audiobooks')].filter(exists);
    const lib = Libraries.migrate({ folders, bookFolders }, sys);
    if (!lib.podcasts.length && exists(path.join(home, 'Podcasts'))) lib.podcasts.push(path.join(home, 'Podcasts'));
    return lib;
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (!win) return;
        if (win.isMinimized()) win.restore();
        win.focus();
    });

    app.whenReady().then(() => {
        const dataDir = app.getPath('userData');
        state = new JsonStore(path.join(dataDir, 'state.json'), {
            settings: DEFAULT_SETTINGS, ratings: {}, pins: [], history: [],
            playCounts: {}, positions: {}, burn: [], session: null, stats: null, devices: {}, bounds: null, playlists: [], quickplay: null,
            books: {}, libraries: null, localPlayed: {},
        });
        state.data.libraries = state.data.libraries ? Libraries.normalize(state.data.libraries) : startingLibraries(state.data);
        delete state.data.folders;
        delete state.data.bookFolders;
        state.data.settings = { ...DEFAULT_SETTINGS, ...state.data.settings };

        library = new Library({ dataDir, getLibraries: () => state.data.libraries });
        podcasts = new Podcasts({
            file: path.join(dataDir, 'podcasts.json'),
            fetch: podcastFetch,
            saveArt: (buf, type) => library.saveArt(buf, type),
            artPath: (name) => library.artPath(name),
            idOf: (p) => (library.recordFor(idFor(p)) ? idFor(p) : null),
        });
        downloads = new Downloads({ podcasts, library, fetch: podcastFetch, folder: podcastsFolder, trash: (file) => shell.trashItem(file) });
        downloads.on('progress', (p) => send('podcast:progress', p));
        devices = new Devices({ state, library, dataDir });
        wireless = new WirelessSync({
            dataDir,
            media: (id) => {
                const rec = library.recordFor(id);
                const file = rec && SYNC_KINDS.reduce((p, k) => p || library.pathFor(id, k), null);
                return file ? { rec: library.forSync(file, rec), file, art: rec.art ? library.artPath(rec.art) : null } : null;
            },
            match: (files) => matchFiles(Object.entries(library.store.data.items).map(([p, rec]) => library.forSync(p, rec)), files),
        });
        autoLink();
        wireless.on('changed', () => { autoLink(); send('wireless:changed', wireless.info()); send('device:synced', syncedMap()); });
        wireless.on('pairing', (e) => send('wireless:pairing', e));
        wireless.on('asking', (p) => send('device:asking', p));
        wireless.on('progress', (p) => send('wireless:progress', p));

        let saved = podcasts.savedKey();
        library.on('changed', () => {
            send('library:changed', library.forWindow());
            const now = podcasts.savedKey();
            if (now !== saved) { saved = now; send('podcasts:changed', podcasts.list()); } // a downloaded episode came or went
            // New or moved songs may match files already on a device.
            for (const slot of Object.keys(SLOTS)) if (devices.get(slot)?.scannedAt && !devices.scans[slot]) devices.resolve(slot);
            send('device:synced', syncedMap());
        });
        library.on('progress', (p) => send('library:progress', p));
        library.on('problem', (text) => send('app:error', text));
        podcasts.on('changed', () => send('podcasts:changed', podcasts.list()));

        updates = new Updates({ app });
        updates.on('changed', (u) => send('update:changed', u));
        updates.on('problem', (text, err) => { console.error(`[updates] ${text}:`, err); send('app:error', text); });

        applyTheme();
        registerProtocols();
        registerIpc();
        createWindow();
        // A quick look at local folders (network ones at most daily, in the background), once the
        // window has its collection: the folder walk fills Node's file threads, which also serve
        // the window's own files, so starting it with the window held up opening by ~0.4 s.
        let scanStarted = false;
        const startScan = () => { if (!scanStarted) { scanStarted = true; library.startup(); } };
        afterBoot = () => setTimeout(startScan, STARTUP_SCAN_AFTER_BOOT_MS);
        setTimeout(startScan, STARTUP_SCAN_LATEST_MS); // in case the window never asks
        library.watch(state.data.settings.watch);
        setTimeout(() => podcasts.refresh().catch(() => {}), 10000);
        if (wireless.enabled) wireless.start().catch((err) => report('Wireless sync couldn’t start', err));
    }).catch((err) => {
        console.error('[main] startup failed:', err);
        dialog.showErrorBox('Metro Player couldn’t start', String(err?.stack || err));
        app.quit();
    });

    app.on('window-all-closed', () => app.quit());
    app.on('before-quit', () => {
        state?.flush();
        library?.flush();
        downloads?.stop();
        podcasts?.store.flush();
        devices?.flush();
        wireless?.flush();
        wireless?.stop();
    });
    app.on('will-quit', () => updates?.finish());
}

