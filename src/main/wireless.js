'use strict';
// Wireless sync: an HTTPS server on the local network that paired phones
// running Metro Player connect to: pairing, the list of paired phones, and
// each phone's queue of songs and videos dropped on its icon to sync.
//
// Security model
//   - The desktop has its own self-signed certificate (selfcert.js), made once.
//   - Each phone has its own certificate too and presents it on every
//     connection (mutual TLS). A paired phone is identified by its
//     certificate's SHA-256 fingerprint, so no password or token is ever sent.
//   - Pairing needs a short one-time code shown on the desktop and typed into
//     the phone. The phone finds the desktop over mDNS (below).
//   - The code itself never crosses the network. Each side proves it knows it
//     with an HMAC over both certificate fingerprints, keyed with a slow hash of the code:
//       key   = PBKDF2-SHA256(code, "metro-pair-v2|<desktop fp>|<phone fp>", 200,000 rounds)
//       proof = HMAC-SHA256(key, "metro-pair-v2|<role>|<desktop fp>|<phone fp>")
//     where role is "phone" or "desktop". Someone in the middle sees different
//     fingerprints from each side, so their proofs can't match, and they never
//     learn the code. The desktop's proof back tells the phone it reached the
//     computer whose screen showed the code; from then on it pins that fingerprint.
//   - The code is 10 characters from an alphabet with no 0, O, 1, I or L, so
//     nothing can be misread: about 49 bits. Another computer on the network can pose as
//     this one and collect a phone's proof to try codes against. The slow hash is what
//     keeps that hopeless inside the 10 minutes a code lasts; with a plain HMAC (v1),
//     a hundred rented graphics cards could have done it.
//   - A code lasts 10 minutes and allows 5 wrong tries, then it stops working.
//   - Only devices on this computer's own networks are answered (netguard.js).
//
// Protocol v1 (JSON over HTTPS, client certificate required)
//   GET  /v1/hello  → { app, protocol, pair, id, name, paired, pairing }   anyone; pair: the proofs' version
//   POST /v1/pair   { v: 2, name, proof } → { id, name, deviceId, proof }   while pairing
//   GET  /v1/ping   → { ok, name }                                    paired phones only
//   POST /v1/unpair → { ok }   the phone forgets the desktop and asks to be forgotten too
//   GET  /v1/events → text/event-stream, kept open while Metro Player is open on the phone.
//                     "queue" events say what's waiting; the open stream is what makes the
//                     phone's icon on the desktop light up.
//   GET  /v1/queue  → { items: [{ id, kind, size, path, title, artist, album, cover? }],
//                       playlists: [{ id, name, songs: [{ path, title, artist, album, duration }] }] }
//                     path is where it goes on the phone: Music/Artist/Album/file, Videos/file,
//                     Audiobooks/folder/file or Podcasts/series/file. cover, on an audiobook file or
//                     an episode, names its picture: the same name is the same picture.
//                     A playlist's songs are listed in order with the same paths, so the phone can
//                     find each one where it put it (or by its tags) and write the playlist file.
//                     Playlists come after the files they list.
//   GET  /v1/file/<id> → the file, with Range support so a broken download can carry on.
//                     Only ids in that phone's queue are served.
//   GET  /v1/cover/<id> → the picture named by that item's cover. Also only for ids in the queue.
//   POST /v1/done   { id, result: "copied" | "skipped" | "failed", error? } → { ok, left }
//                   { playlist: id, result, error? } for a playlist
//   POST /v1/inventory { files: [...], playlists?: [{ id, name }], total, free, books?, podcasts? } → { ok, files, matched }
//                     what's on the phone, asked for with an "inventory" event. A song's key is
//                     the phone's own id for it. books and podcasts: true from an app that knows
//                     where to put those; they aren't sent to one that doesn't.
//   A "delete" event { job, files: [{ key, path }] } asks the phone to delete songs from its list.
//   POST /v1/deleted { job, deleted: [key], asking? } → { ok }
//                     which ones are gone. asking: Android wants a yes on the phone for that many
//                     more (songs Metro Player didn't put there); a second post says how it went.
//
// While the server runs it's announced on the local network over mDNS as
// _metroplayer._tcp with TXT { v, id, n }, so a phone given a code can find it,
// and a paired phone can follow an address change.

const https = require('https');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { promisify } = require('util');
const { Bonjour } = require('bonjour-service');
const { JsonStore } = require('./store');
const { makeSelfSigned, fingerprint } = require('./selfcert');
const { parseRange, mimeFor } = require('./paths');
const { isLocalPeer } = require('./netguard');
const { destRel, fileKey, strangerSong } = require('./devices');

const PROTOCOL = 1;
const PAIR_VERSION = 2; // how proofs are made; phones that make them another way are told to update
const PAIR_ROUNDS = 200000;
const DEFAULT_PORT = 52740;
// Digits 2-9 and letters without I, L, O or U: nothing that looks like another character.
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LEN = 10; // 30^10, about 49 bits
const PAIR_TTL_MS = 10 * 60 * 1000;
const MAX_TRIES = 5;
const MAX_BODY = 4096;
const MAX_INVENTORY_BODY = 32 * 1024 * 1024; // a phone's list of its songs, videos and pictures
const MAX_INVENTORY_FILES = 200000;
const INVENTORY_WAIT_MS = 2 * 60 * 1000; // how long "checking" shows while the phone makes its list
const DELETE_WAIT_MS = 150 * 1000; // the phone itself waits two minutes for a yes
const MAX_PHONES = 16;
const SEEN_SAVE_MS = 60 * 1000;
const HEARTBEAT_MS = 20 * 1000; // keeps an idle event stream open through routers, and shows when it's gone
const FILE_KINDS = new Set(['video', 'picture', 'book', 'podcast']); // anything else is a song
const STREAMED = Symbol('streamed'); // a route that wrote its own reply
// Interfaces that aren't the home network: containers, VMs and VPNs.
const SKIP_IFACE = /^(lo|docker|br-|veth|virbr|vmnet|vboxnet|lxc|lxd|podman|cni|flannel|tailscale|zt|tun|tap|wg)/i;

// ─── pairing helpers (pure, shared with the phone's implementation) ─────────

/** A new pairing code: 10 characters from CODE_ALPHABET, evenly spread (bytes of 240 and up are skipped). */
function newCode() {
    let code = '';
    while (code.length < CODE_LEN) {
        for (const b of crypto.randomBytes(16)) if (b < 240 && code.length < CODE_LEN) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    }
    return code;
}

/** Upper case, without the dash or spaces. */
function normCode(s) {
    return String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
}

const formatCode = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;

/** The key both proofs are made with: slow to work out, so codes can't be tried quickly. */
function pairKey(code, desktopFp, phoneFp) {
    return promisify(crypto.pbkdf2)(normCode(code), `metro-pair-v2|${desktopFp}|${phoneFp}`, PAIR_ROUNDS, 32, 'sha256');
}

/** HMAC proof that `role` ("phone" or "desktop") knows the code behind key, bound to both certificates. */
function pairProof(key, role, desktopFp, phoneFp) {
    return crypto.createHmac('sha256', key).update(`metro-pair-v2|${role}|${desktopFp}|${phoneFp}`).digest('hex');
}

/** Constant-time comparison of two 32-byte hex strings. */
function sameHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || !/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false;
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

/** This computer's IPv4 addresses on the local network, wired and Wi-Fi first. */
function lanAddresses(ifaces = os.networkInterfaces()) {
    const out = [];
    for (const [name, list] of Object.entries(ifaces)) {
        if (SKIP_IFACE.test(name)) continue;
        for (const a of list || []) {
            const v4 = a.family === 'IPv4' || a.family === 4;
            if (v4 && !a.internal && !a.address.startsWith('169.254.')) out.push({ name, address: a.address });
        }
    }
    const rank = (n) => (/^(w|e)/i.test(n) ? 0 : 1);
    return out.sort((x, y) => rank(x.name) - rank(y.name)).map((a) => a.address);
}


const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);

// ─── server ─────────────────────────────────────────────────────────────────

class HttpError extends Error {
    constructor(status, code) { super(code); this.status = status; this.code = code; }
}

class WirelessSync extends EventEmitter {
    /**
     * @param {{ dataDir: string, name?: string, now?: () => number, port?: number, advertise?: boolean,
     *   media?: (id: string) => ({ file: string, rec: object, art?: string } | null) }} opts
     *   port overrides the saved port (tests pass 0 for any free port); advertise: false skips mDNS;
     *   media looks up a song or video in the collection: its file, its record and its picture's file;
     *   match turns the files a phone lists into collection ids (see Devices' matchFiles).
     */
    constructor({ dataDir, name = os.hostname(), now = Date.now, port, advertise = true, media = () => null, match = () => [] } = {}) {
        super();
        this.media = media;
        this.match = match;
        this.checking = new Map(); // phone id -> timer, while waiting for its list of files
        this.songs = new Map(); // phone id -> the songs, audiobook files and episodes it listed since the app started, with their matches
        this.deletes = new Map(); // job id -> { phoneId, settle }
        this.streams = new Map(); // phone id -> Set of open event-stream responses
        this.advertise = advertise;
        this.bonjour = null;
        this.dir = path.join(dataDir, 'wireless');
        this.name = cleanName(name) || 'Metro Player';
        this.now = now;
        this.portOverride = port;
        this.store = new JsonStore(path.join(dataDir, 'wireless.json'), { enabled: false, port: DEFAULT_PORT, id: null, phones: [] });
        if (!this.store.data.id) { this.store.data.id = crypto.randomUUID(); this.store.flush(); }
        if (!Array.isArray(this.store.data.phones)) this.store.data.phones = [];
        for (const p of this.store.data.phones) {
            if (!Array.isArray(p.queue)) p.queue = [];
            if (!Array.isArray(p.synced)) p.synced = [];
            if (!Array.isArray(p.lists)) p.lists = [];
        }
        if (mergeRepairs(this.store.data.phones)) this.store.flush();
        this.server = null;
        this.session = null; // { code, expiresAt, tries }
        this.error = null;
        this.sockets = new Set();
        this.identity = null; // { key, cert, fp }
    }

    get enabled() { return this.store.data.enabled === true; }
    get port() { return this.server?.address()?.port ?? null; }

    /** Loads the desktop's key and certificate, making them the first time. The key file is readable by this user only. */
    loadIdentity() {
        if (this.identity) return this.identity;
        const keyFile = path.join(this.dir, 'key.pem');
        const certFile = path.join(this.dir, 'cert.pem');
        let key, cert;
        try {
            key = fs.readFileSync(keyFile, 'utf8');
            cert = fs.readFileSync(certFile, 'utf8');
            crypto.createPrivateKey(key);
        } catch {
            ({ key, cert } = makeSelfSigned({ commonName: `Metro Player on ${this.name}` }));
            fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
            fs.writeFileSync(keyFile, key, { mode: 0o600 });
            fs.writeFileSync(certFile, cert);
        }
        this.identity = { key, cert, fp: fingerprint(cert) };
        return this.identity;
    }

    /** Turns wireless sync on or off and remembers the choice. */
    async setEnabled(on) {
        this.store.data.enabled = Boolean(on);
        this.store.flush();
        if (on) await this.start(); else await this.stop();
        return this.info();
    }

    async start() {
        if (this.server) return;
        const { key, cert } = this.loadIdentity();
        const server = https.createServer({
            key, cert,
            requestCert: true,
            rejectUnauthorized: false, // phones' certificates are self-signed; handle() checks fingerprints
            minVersion: 'TLSv1.3',
            handshakeTimeout: 10000,
        }, (req, res) => this.handle(req, res));
        server.headersTimeout = 15000;
        server.requestTimeout = 30000;
        server.keepAliveTimeout = 30000;
        server.maxConnections = 32;
        server.on('connection', (sock) => { if (!isLocalPeer(sock.remoteAddress)) sock.destroy(); });
        server.on('secureConnection', (sock) => {
            this.sockets.add(sock);
            sock.once('close', () => this.sockets.delete(sock));
        });
        server.on('tlsClientError', () => { /* port scans and wrong clients: nothing to do */ });
        const listen = (port) => new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, () => { server.off('error', reject); resolve(); });
        });
        const wanted = this.portOverride ?? this.store.data.port ?? DEFAULT_PORT;
        try {
            await listen(wanted);
        } catch (err) {
            if (err.code !== 'EADDRINUSE' || wanted === 0) { this.error = err.message; this.emit('changed'); throw err; }
            await listen(0); // the usual port is taken: any free one, kept for next time
        }
        this.server = server;
        this.error = null;
        this.announce();
        if (this.portOverride === undefined && this.store.data.port !== this.port) { this.store.data.port = this.port; this.store.flush(); }
        this.emit('changed');
    }

    /** Announces the server over mDNS. If it fails (no network yet, say), phones can't find the computer. */
    announce() {
        if (!this.advertise) return;
        try {
            this.bonjour = new Bonjour({}, (err) => console.warn('[wireless] mDNS:', err?.message || err));
            const svc = this.bonjour.publish({
                name: `Metro Player ${this.store.data.id.slice(0, 8)}`, // unique on the network; n is the name people see
                type: 'metroplayer',
                port: this.port,
                txt: { v: String(PROTOCOL), id: this.store.data.id, n: this.name },
            });
            svc.on('error', (err) => console.warn('[wireless] mDNS:', err?.message || err));
        } catch (err) {
            console.warn('[wireless] mDNS:', err.message);
        }
    }

    async stop() {
        this.session = null;
        const bonjour = this.bonjour;
        this.bonjour = null;
        if (bonjour) await new Promise((resolve) => bonjour.unpublishAll(() => { bonjour.destroy(); resolve(); }));
        const server = this.server;
        if (!server) return;
        this.server = null;
        await new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections?.();
            for (const s of this.sockets) s.destroy();
        });
        this.emit('changed');
    }

    flush() { this.store.flush(); }

    /** What settings shows. Fingerprints stay in the main process. */
    info() {
        return {
            enabled: this.enabled,
            running: Boolean(this.server),
            error: this.error,
            name: this.name,
            port: this.port,
            addresses: this.server ? lanAddresses() : [],
            pairing: Boolean(this.liveSession()),
            phones: this.store.data.phones.map(({ id, name, pairedAt, lastSeen, queue, lists, synced, lastError, files, scannedAt, space, playlists, screen }) => ({
                id, name, pairedAt, lastSeen, connected: this.isConnected(id), queued: queue.length + lists.length, synced: synced.length, lastError: lastError || null,
                screen: screen || null, scanning: this.checking.has(id), files: files ?? null, scannedAt: scannedAt || null, space: space || null,
                playlists: (playlists || []).map((pl) => ({ id: pl.id, name: pl.name })),
            })),
        };
    }

    // ─── syncing ────────────────────────────────────────────────────────────

    /** True while the phone has its event stream open: Metro Player is open on it and it can reach this computer. */
    isConnected(phoneId) { return (this.streams.get(phoneId)?.size || 0) > 0; }

    /** Song and video ids on each paired phone, keyed like device slots: { 'wifi:<id>': [...] }. */
    syncedMap() {
        const out = {};
        for (const p of this.store.data.phones) out[`wifi:${p.id}`] = p.synced;
        return out;
    }

    /**
     * Adds songs, videos, pictures, audiobooks and episodes to a phone's queue. Anything already queued is left where it is;
     * something synced before is sent again, and the phone skips it if it still has it.
     * Playlists ([{ id, name, ids }], see playlists.js cleanPlaylists) wait in the phone's list
     * queue; one queued again replaces the waiting copy. Returns { queued, already, lists, connected, name }.
     */
    queue(phoneId, ids, playlists = []) {
        const phone = this.store.data.phones.find((p) => p.id === phoneId);
        if (!phone) throw new Error('That phone isn’t paired any more.');
        for (const [kind, takes, what] of [['book', phone.books, 'audiobooks'], ['podcast', phone.podcasts, 'podcasts']]) {
            if (!takes && ids.some((id) => this.media(id)?.rec.kind === kind)) throw new Error(`Update Metro Player on ${phone.name} to sync ${what} over Wi-Fi.`);
        }
        const waiting = new Set(phone.queue);
        let queued = 0, already = 0;
        for (const id of ids) {
            if (waiting.has(id)) { already++; continue; }
            if (!this.media(id)) continue;
            phone.queue.push(id);
            waiting.add(id);
            queued++;
        }
        for (const pl of playlists) {
            phone.lists = phone.lists.filter((l) => l.id !== pl.id);
            phone.lists.push({ id: pl.id, name: pl.name, ids: pl.ids });
        }
        phone.lastError = null;
        this.store.save();
        if (queued || playlists.length) this.notify(phone);
        this.emit('changed');
        return { queued, already, lists: playlists.length, connected: this.isConnected(phoneId), name: phone.name };
    }

    /**
     * Asks the phone, if it's listening, for a list of the songs, videos and pictures on it (it posts
     * the list to /v1/inventory), so the computer knows what's there however it got there.
     * Returns false when the phone isn't connected.
     */
    requestInventory(phoneId) {
        const streams = this.streams.get(phoneId);
        if (!streams?.size) return false;
        for (const res of streams) res.write('event: inventory\ndata: {}\n\n');
        clearTimeout(this.checking.get(phoneId));
        const t = setTimeout(() => { this.checking.delete(phoneId); this.emit('changed'); }, INVENTORY_WAIT_MS);
        t.unref?.();
        this.checking.set(phoneId, t);
        this.emit('changed');
        return true;
    }

    /** The phone's list of what's on it: what matches the collection becomes what's synced. */
    async inventory(phone, req) {
        const body = await readJson(req, MAX_INVENTORY_BODY);
        if (!Array.isArray(body.files)) throw new HttpError(400, 'bad-list');
        const str = (v) => (typeof v === 'string' ? v.slice(0, 1000) : '');
        const num = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
        const files = body.files.slice(0, MAX_INVENTORY_FILES).filter((f) => f && typeof f === 'object').map((f) => ({
            path: str(f.path), size: num(f.size), title: str(f.title), artist: str(f.artist),
            albumArtist: str(f.albumArtist), album: str(f.album), duration: num(f.duration), key: str(f.key).slice(0, 40), kind: FILE_KINDS.has(f.kind) ? f.kind : 'song',
        }));
        const ids = this.match(files);
        phone.synced = ids;
        this.songs.set(phone.id, files.filter((f) => f.kind !== 'video' && f.kind !== 'picture'));
        if (Array.isArray(body.playlists)) {
            // The phone sends names only; the songs are kept from when each was synced.
            const songs = new Map((phone.playlists || []).filter((x) => x.id && x.ids).map((x) => [x.id, x.ids]));
            phone.playlists = body.playlists.slice(0, 2000).filter((pl) => pl && typeof pl === 'object')
                .map((pl) => ({ id: str(pl.id).slice(0, 64) || null, name: cleanName(pl.name) || 'Playlist' }))
                .map((pl) => (songs.has(pl.id) ? { ...pl, ids: songs.get(pl.id) } : pl));
        }
        phone.files = files.length;
        phone.books = body.books === true; // older phone apps would file these under music
        phone.podcasts = body.podcasts === true;
        phone.screen = cleanScreen(body.screen) || phone.screen || null;
        const sum = (kind) => files.reduce((t, f) => t + (f.kind === kind ? f.size || 0 : 0), 0);
        phone.space = num(body.total) ? { total: body.total, free: num(body.free) ?? 0, musicBytes: sum('song'), videoBytes: sum('video'), pictureBytes: sum('picture'), bookBytes: sum('book'), podcastBytes: sum('podcast') } : null;
        phone.scannedAt = this.now();
        clearTimeout(this.checking.get(phone.id));
        this.checking.delete(phone.id);
        this.store.save();
        this.emit('changed');
        return { ok: true, files: files.length, matched: ids.length };
    }

    /** The playlists on a phone: [{ id, name, ids }]; ids is null when the songs aren't known. */
    playlistSongs(phoneId) {
        const phone = this.store.data.phones.find((p) => p.id === phoneId);
        return (phone?.playlists || []).map((pl) => ({ id: pl.id, name: pl.name, ids: pl.ids || null }));
    }

    /** The phone's songs that aren't in the collection; none until it has sent its list. */
    strangers(phoneId) {
        return (this.songs.get(phoneId) || []).filter((f) => !f.id && f.kind === 'song').map((f) => strangerSong(songKey(f), f.path, f));
    }

    /**
     * Asks a connected phone to delete songs, audiobook files or episodes: every copy of each. ids are collection ids or a
     * stranger's id. Resolves, once the phone has answered, to { deleted: [ids], failed: [ids], files }
     * (files: the phone's entries that went). Emits 'asking' when the phone's owner has to say yes there.
     */
    async remove(phoneId, ids) {
        const phone = this.store.data.phones.find((p) => p.id === phoneId);
        const stream = [...(this.streams.get(phoneId) || [])].at(-1);
        if (!phone || !stream) throw new Error('The phone isn’t connected.');
        const listed = this.songs.get(phoneId);
        if (!listed) throw new Error(`Still checking ${phone.name}. Try again in a moment.`);
        const want = new Set(ids);
        const files = listed.filter((f) => want.has(f.id || fileKey(songKey(f))));
        if (files.some((f) => !f.key)) throw new Error(`Update Metro Player on ${phone.name} to delete over Wi-Fi.`);
        const gone = new Set();
        if (files.length) {
            const job = crypto.randomUUID();
            await new Promise((resolve) => {
                const settle = () => { clearTimeout(timer); stream.off('close', settle); this.deletes.delete(job); resolve(); };
                const timer = setTimeout(settle, DELETE_WAIT_MS);
                stream.once('close', settle);
                this.deletes.set(job, { phoneId, settle, gone });
                stream.write(`event: delete\ndata: ${JSON.stringify({ job, files: files.map((f) => ({ key: f.key, path: f.path })) })}\n\n`);
            });
        }
        const left = new Set(files.filter((f) => !gone.has(f.key)).map((f) => f.id || fileKey(songKey(f))));
        const there = new Set(files.map((f) => f.id || fileKey(songKey(f))));
        return {
            deleted: ids.filter((id) => there.has(id) && !left.has(id)), failed: ids.filter((id) => !there.has(id) || left.has(id)),
            files: files.filter((f) => gone.has(f.key)),
        };
    }

    /** The phone says which songs it deleted. Kept even when nobody's waiting any more: they're gone all the same. */
    async deleted(phone, req) {
        const body = await readJson(req, MAX_INVENTORY_BODY);
        const keys = new Set((Array.isArray(body.deleted) ? body.deleted : []).filter((k) => typeof k === 'string'));
        const listed = this.songs.get(phone.id) || [];
        const kept = listed.filter((f) => !keys.has(f.key));
        if (kept.length !== listed.length) {
            this.songs.set(phone.id, kept);
            const still = new Set(kept.map((f) => f.id));
            this.forgetSynced(phone.id, listed.filter((f) => f.id && !still.has(f.id)).map((f) => f.id));
        }
        const job = this.deletes.get(body.job);
        if (job && job.phoneId === phone.id) {
            for (const k of keys) job.gone.add(k);
            if (Number.isFinite(body.asking) && body.asking > 0) this.emit('asking', { phoneId: phone.id, name: phone.name });
            else job.settle();
        }
        return { ok: true };
    }

    /** Songs no longer on the phone (deleted there, or over USB). */
    forgetSynced(phoneId, ids) {
        const phone = this.store.data.phones.find((p) => p.id === phoneId);
        if (!phone || !ids.length) return;
        const gone = new Set(ids);
        phone.synced = phone.synced.filter((id) => !gone.has(id));
        this.store.save();
        this.emit('changed');
    }

    /** Tells the phone, if it's listening, how much is waiting. */
    notify(phone) {
        for (const res of this.streams.get(phone.id) || []) res.write(`event: queue\ndata: ${JSON.stringify({ queued: phone.queue.length + phone.lists.length })}\n\n`);
    }

    /** What's in a phone's queue, with where each goes on the phone. Ids no longer in the collection drop out. */
    queueItems(phone) {
        const items = [];
        for (const id of phone.queue) {
            const m = this.media(id);
            if (!m) continue;
            const { rec, file } = m;
            items.push({
                id, kind: FILE_KINDS.has(rec.kind) ? rec.kind : 'song', size: rec.size || 0,
                path: destRel('', rec, file).split(path.sep).join('/'),
                title: rec.title || '', artist: rec.albumArtist || rec.artist || '', album: rec.album || '',
                ...(m.art && (rec.kind === 'book' || rec.kind === 'podcast') ? { cover: rec.art } : {}),
            });
        }
        if (items.length !== phone.queue.length) { phone.queue = items.map((i) => i.id); this.store.save(); }
        return items;
    }

    /** The playlists waiting for a phone, each song with the path it has (or will have) on the phone. */
    queuePlaylists(phone) {
        return phone.lists.map((pl) => ({
            id: pl.id, name: pl.name,
            songs: pl.ids.map((id) => this.media(id)).filter((m) => m && m.rec.kind !== 'video').map(({ rec, file }) => ({
                path: destRel('', rec, file).split(path.sep).join('/'),
                title: rec.title || '', artist: rec.artist || '', album: rec.album || '',
                duration: Number.isFinite(rec.duration) ? Math.round(rec.duration) : null,
            })),
        }));
    }

    openStream(phone, req, res) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`event: queue\ndata: ${JSON.stringify({ queued: phone.queue.length + phone.lists.length })}\n\n`);
        let set = this.streams.get(phone.id);
        if (!set) this.streams.set(phone.id, (set = new Set()));
        const first = set.size === 0;
        set.add(res);
        const beat = setInterval(() => res.write(': still here\n\n'), HEARTBEAT_MS);
        req.socket.setKeepAlive(true, HEARTBEAT_MS);
        const close = () => {
            clearInterval(beat);
            set.delete(res);
            if (!set.size) { this.streams.delete(phone.id); clearTimeout(this.checking.get(phone.id)); this.checking.delete(phone.id); this.emit('changed'); }
        };
        res.on('close', close);
        if (first) { this.emit('changed'); this.requestInventory(phone.id); }
        return STREAMED;
    }

    /** Sends a queued item's file, or the picture that goes with it. */
    async serveFile(phone, id, req, res, { cover = false } = {}) {
        if (!phone.queue.includes(id)) throw new HttpError(404, 'not-queued');
        const m = this.media(id);
        const file = cover ? m?.art : m?.file;
        if (!file) throw new HttpError(404, 'gone');
        let st;
        try { st = await fs.promises.stat(file); } catch { throw new HttpError(404, 'gone'); }
        const headers = { 'Content-Type': mimeFor(file), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
        let stream;
        const range = req.headers.range;
        if (range) {
            const r = parseRange(range, st.size);
            if (!r) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return STREAMED; }
            headers['Content-Range'] = `bytes ${r.start}-${r.end}/${st.size}`;
            headers['Content-Length'] = r.end - r.start + 1;
            res.writeHead(206, headers);
            stream = fs.createReadStream(file, { start: r.start, end: r.end });
        } else {
            headers['Content-Length'] = st.size;
            res.writeHead(200, headers);
            stream = fs.createReadStream(file);
        }
        stream.on('error', () => res.destroy());
        res.on('close', () => stream.destroy());
        stream.pipe(res);
        return STREAMED;
    }

    async done(phone, req) {
        const body = await readJson(req);
        if (typeof body.playlist === 'string') return this.playlistDone(phone, body);
        const id = typeof body.id === 'string' ? body.id : '';
        if (!phone.queue.includes(id)) return { ok: true, left: phone.queue.length + phone.lists.length };
        phone.queue = phone.queue.filter((q) => q !== id);
        if (body.result === 'copied' || body.result === 'skipped') {
            if (!phone.synced.includes(id)) phone.synced.push(id);
        } else {
            phone.lastError = cleanName(body.error) || 'A file didn’t copy.';
        }
        this.store.save();
        this.emit('progress', { phoneId: phone.id, name: phone.name, id, result: String(body.result || ''), left: phone.queue.length + phone.lists.length, error: phone.lastError || null });
        this.emit('changed');
        return { ok: true, left: phone.queue.length + phone.lists.length };
    }

    /** The phone wrote (or couldn't write) a playlist file. */
    playlistDone(phone, body) {
        const pl = phone.lists.find((l) => l.id === body.playlist);
        if (!pl) return { ok: true, left: phone.queue.length + phone.lists.length };
        phone.lists = phone.lists.filter((l) => l !== pl);
        if (body.result === 'copied') {
            phone.playlists = [...(phone.playlists || []).filter((x) => x.id !== pl.id), { id: pl.id, name: pl.name, ids: pl.ids }];
        } else {
            phone.lastError = cleanName(body.error) || 'A playlist didn’t copy.';
        }
        const left = phone.queue.length + phone.lists.length;
        this.store.save();
        this.emit('progress', { phoneId: phone.id, name: phone.name, playlist: pl.id, result: String(body.result || ''), left, error: phone.lastError || null });
        this.emit('changed');
        return { ok: true, left };
    }

    /** Opens a pairing window with a fresh code. Only one at a time; a new one replaces the old. */
    openPairing() {
        if (!this.server) throw new Error('Turn on wireless sync first.');
        const code = newCode();
        this.session = { code, expiresAt: this.now() + PAIR_TTL_MS, tries: 0 };
        const addresses = lanAddresses();
        return { code: formatCode(code), expiresAt: this.session.expiresAt, addresses, port: this.port };
    }

    closePairing() { this.session = null; }

    liveSession() {
        if (this.session && this.now() >= this.session.expiresAt) {
            this.session = null;
            this.emit('pairing', { state: 'expired' });
        }
        return this.session;
    }

    /** Removes a paired phone and drops any connection it has open, except `keep` (the one asking, so it hears back). */
    forget(id, keep = null) {
        const phone = this.store.data.phones.find((p) => p.id === id);
        if (!phone) return false;
        this.store.data.phones = this.store.data.phones.filter((p) => p !== phone);
        this.store.flush();
        for (const res of this.streams.get(id) || []) res.destroy();
        this.streams.delete(id);
        this.songs.delete(id);
        for (const s of this.sockets) if (s !== keep && peerFp(s) === phone.fp) s.destroy();
        this.emit('changed');
        return true;
    }

    // ─── requests ───────────────────────────────────────────────────────────

    async handle(req, res) {
        try {
            const out = await this.route(req, res);
            if (out !== STREAMED) send(res, 200, out);
        } catch (err) {
            if (err instanceof HttpError) send(res, err.status, { error: err.code });
            else { console.error('[wireless]', err); send(res, 500, { error: 'server-error' }); }
        }
    }

    async route(req, res) {
        const phoneFp = peerFp(req.socket);
        const { pathname } = new URL(req.url, 'https://desktop');
        const phone = phoneFp ? this.store.data.phones.find((p) => p.fp === phoneFp) : null;

        if (pathname === '/v1/hello' && req.method === 'GET') {
            return { app: 'metro-player', protocol: PROTOCOL, pair: PAIR_VERSION, id: this.store.data.id, name: this.name, paired: Boolean(phone), pairing: Boolean(this.liveSession()) };
        }
        if (pathname === '/v1/pair' && req.method === 'POST') return this.pair(req, phoneFp);

        if (!phone) throw new HttpError(401, 'not-paired');
        if (this.now() - (phone.lastSeen || 0) > SEEN_SAVE_MS) { phone.lastSeen = this.now(); this.store.save(); this.emit('changed'); }

        if (pathname === '/v1/ping' && req.method === 'GET') return { ok: true, name: this.name };
        if (pathname === '/v1/unpair' && req.method === 'POST') { this.forget(phone.id, req.socket); return { ok: true }; }
        if (pathname === '/v1/events' && req.method === 'GET') return this.openStream(phone, req, res);
        if (pathname === '/v1/queue' && req.method === 'GET') return { items: this.queueItems(phone), playlists: this.queuePlaylists(phone) };
        const item = /^\/v1\/(file|cover)\/(.+)$/.exec(pathname);
        if (item && req.method === 'GET') {
            let id;
            try { id = decodeURIComponent(item[2]); } catch { throw new HttpError(400, 'bad-id'); }
            return this.serveFile(phone, id, req, res, { cover: item[1] === 'cover' });
        }
        if (pathname === '/v1/done' && req.method === 'POST') return this.done(phone, req);
        if (pathname === '/v1/deleted' && req.method === 'POST') return this.deleted(phone, req);
        if (pathname === '/v1/inventory' && req.method === 'POST') return this.inventory(phone, req);
        throw new HttpError(404, 'not-found');
    }

    async pair(req, phoneFp) {
        if (!phoneFp) throw new HttpError(400, 'client-certificate-required');
        const body = await readJson(req);
        const s = this.liveSession();
        if (!s || s.tries >= MAX_TRIES) throw new HttpError(409, 'not-pairing');
        if (body.v !== PAIR_VERSION) throw new HttpError(426, 'update-needed');
        // Counted before the slow hash, not after, so tries sent all at once can't get past the limit.
        s.tries += 1;
        const { fp: desktopFp } = this.loadIdentity();
        const key = await pairKey(s.code, desktopFp, phoneFp);
        if (!sameHex(body.proof, pairProof(key, 'phone', desktopFp, phoneFp))) {
            if (s.tries >= MAX_TRIES && this.session === s) { this.session = null; this.emit('pairing', { state: 'locked' }); }
            throw new HttpError(403, 'wrong-code');
        }
        if (this.liveSession() !== s) throw new HttpError(409, 'not-pairing'); // used, closed or expired meanwhile
        const phones = this.store.data.phones;
        const name = cleanName(body.name) || 'Phone';
        const device = cleanDevice(body.device);
        // A phone that pairs again (reinstalled, or its data cleared) has a new key but the same
        // device id, so it takes over its old pairing: same id, so its USB link and what's synced
        // carry over. Pairings from before phones sent an id are matched by name.
        let phone = phones.find((p) => p.fp === phoneFp)
            || (device && phones.find((p) => p.device === device))
            || phones.find((p) => !p.device && p.name === name);
        if (phone && phone.fp !== phoneFp) {
            const oldFp = phone.fp;
            phone.fp = phoneFp;
            phone.pairedAt = this.now();
            for (const res of this.streams.get(phone.id) || []) res.destroy();
            for (const so of this.sockets) if (peerFp(so) === oldFp) so.destroy();
        }
        if (!phone) {
            if (phones.length >= MAX_PHONES) throw new HttpError(409, 'too-many-phones');
            phone = { id: crypto.randomUUID(), fp: phoneFp, pairedAt: this.now(), queue: [], lists: [], synced: [] };
            phones.push(phone);
        }
        if (device) phone.device = device;
        phone.name = name;
        phone.lastSeen = this.now();
        this.session = null;
        this.store.flush();
        this.emit('pairing', { state: 'paired', name: phone.name });
        this.emit('changed');
        return { id: this.store.data.id, name: this.name, deviceId: phone.id, proof: pairProof(key, 'desktop', desktopFp, phoneFp) };
    }
}

/**
 * A phone's screen, for its picture (renderer/js/phoneart.js): { w, h, corner, cutout } in pixels held
 * upright, and mm, its width in millimetres. Null unless it's a size a phone could be.
 */
function cleanScreen(v) {
    if (!v || typeof v !== 'object') return null;
    const within = (x, lo, hi) => (Number.isFinite(x) && x >= lo && x <= hi ? x : null);
    const w = within(v.w, 200, 10000), h = within(v.h, 200, 10000);
    if (!w || !h || h / w < 1 || h / w > 4) return null;
    const out = { w, h, mm: within(v.mm, 40, 250) ?? 65, corner: within(v.corner, 0, w / 2) ?? 0, cutout: null };
    const c = v.cutout;
    if (c && typeof c === 'object') {
        const cut = { x: within(c.x, 0, w), y: within(c.y, 0, h), w: within(c.w, 1, w), h: within(c.h, 1, h / 4) };
        if (Object.values(cut).every((x) => x !== null) && cut.x + cut.w <= w) out.cutout = cut;
    }
    return out;
}

/** Tells a phone's songs apart: two cards can hold the same path. */
const songKey = (f) => `${f.key}|${f.path}`;

/** A phone's own id (Android's ANDROID_ID: 16 hex digits), or null. */
function cleanDevice(v) {
    return typeof v === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(v) ? v : null;
}

/**
 * Folds pairings that are the same phone paired again (same device id, or for pairings from
 * before phones sent one, the same name) into the first: it keeps its id, so its USB link
 * stays, and takes the newest key. Returns true when anything changed.
 */
function mergeRepairs(phones) {
    const first = new Map();
    let changed = false;
    for (const p of [...phones].sort((a, b) => (a.pairedAt || 0) - (b.pairedAt || 0))) {
        const key = p.device ? `d:${p.device}` : `n:${p.name}`;
        const keep = first.get(key);
        if (!keep) { first.set(key, p); continue; }
        keep.fp = p.fp;
        keep.pairedAt = p.pairedAt;
        keep.lastSeen = Math.max(keep.lastSeen || 0, p.lastSeen || 0) || keep.lastSeen;
        keep.queue = [...new Set([...keep.queue, ...p.queue])];
        keep.synced = [...new Set([...keep.synced, ...p.synced])];
        phones.splice(phones.indexOf(p), 1);
        changed = true;
    }
    return changed;
}

/** The fingerprint of the certificate the other end presented, or null. */
function peerFp(sock) {
    if (!sock || typeof sock.getPeerCertificate !== 'function') return null;
    if (sock.metroFp !== undefined) return sock.metroFp;
    const cert = sock.getPeerCertificate();
    sock.metroFp = cert?.raw ? fingerprint(cert.raw) : null;
    return sock.metroFp;
}

function send(res, status, body) {
    if (res.headersSent) return;
    const json = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(json), 'Cache-Control': 'no-store' });
    res.end(json);
}

function readJson(req, max = MAX_BODY) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        const onData = (c) => {
            size += c.length;
            if (size <= max) { chunks.push(c); return; }
            req.off('data', onData);
            req.resume(); // drain the rest, so the reply still gets through
            reject(new HttpError(413, 'too-large'));
        };
        req.on('data', onData);
        req.on('end', () => {
            try {
                const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
            } catch { reject(new HttpError(400, 'bad-json')); }
        });
        req.on('error', reject);
    });
}

module.exports = { WirelessSync, mergeRepairs, pairKey, pairProof, newCode, normCode, formatCode, sameHex, lanAddresses, CODE_ALPHABET, DEFAULT_PORT, PAIR_TTL_MS, MAX_TRIES };
