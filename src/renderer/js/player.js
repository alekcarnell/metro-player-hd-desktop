// Playback: one <audio> for songs, audiobooks and podcast episodes, the now-playing
// <video> for videos. Owns the queue, play counts, podcast and audiobook resume points,
// the saved session and the OS media controls (MPRIS / SMTC via mediaSession).
import { store, persist, normalizeStats, noteRecent } from './state.js';
import { shuffle, dayKey } from './util.js';
import { artFor, chapterAt, markPlayed, get } from './model.js';

export const P = { queue: [], qi: -1, playing: false, shuffle: false, repeat: false, dj: null, pos: 0, len: 0, muted: false };

const bus = new EventTarget();
export const on = (ev, fn) => bus.addEventListener(ev, (e) => fn(e.detail));
const emit = (ev, detail) => bus.dispatchEvent(new CustomEvent(ev, { detail }));

const audio = new Audio();
audio.preload = 'auto';
audio.crossOrigin = 'anonymous'; // media:// answers with CORS headers, so Web Audio can read the samples
let video = null;

// ─── Web Audio graph: element -> analyser (feeds the aurora) -> gain (volume) -> speakers
let ctx = null, analyser = null, gain = null;
const sources = new WeakMap();
function connect(m) {
    if (!ctx || !m || sources.has(m)) return;
    const src = ctx.createMediaElementSource(m);
    src.connect(analyser);
    sources.set(m, src);
}
function ensureGraph() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); return; }
    try {
        ctx = new AudioContext();
        analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0.3; // quick to react
        analyser.minDecibels = -90;
        analyser.maxDecibels = -10; // headroom, so loud music doesn't pin every band at the top
        gain = ctx.createGain();
        analyser.connect(gain);
        gain.connect(ctx.destination);
        connect(audio);
        connect(video);
    } catch (err) {
        console.warn('[player] no Web Audio; the visualizer stays idle', err);
        ctx = null; analyser = null; gain = null;
    }
    applyVolume();
}
/** The analyser node, or null before anything has played. */
export const getAnalyser = () => analyser;

export const cur = () => P.queue[P.qi] || null;
const elFor = (c) => (c && c.kind === 'video' && video ? video : audio);
const active = () => elFor(cur());

let counted = false, errors = 0, lastPosSave = 0, lastSessionSave = 0, lastStatsSave = 0, lastT = null;

function wire(m) {
    m.addEventListener('timeupdate', () => {
        if (m !== active()) return;
        if (!m.paused && lastT !== null) {
            const d = m.currentTime - lastT;
            if (d > 0 && d < 2) addListen(cur(), d); // ignore seeks
        }
        lastT = m.paused ? null : m.currentTime;
        P.pos = m.currentTime;
        if (Number.isFinite(m.duration) && m.duration > 0) P.len = m.duration;
        emit('time');
        onProgress();
    });
    m.addEventListener('loadedmetadata', () => {
        if (m !== active()) return;
        if (Number.isFinite(m.duration)) P.len = m.duration;
        emit('time');
    });
    m.addEventListener('play', () => { if (m === active()) { P.playing = true; emit('state'); mediaState('playing'); } });
    m.addEventListener('pause', () => {
        if (m !== active()) return;
        P.playing = false; emit('state'); mediaState('paused');
        lastT = null;
        savePosition(true); saveSession(true); saveStats(true);
    });
    m.addEventListener('playing', () => { errors = 0; });
    m.addEventListener('ended', () => {
        if (m !== active()) return;
        if (cur()?.kind === 'song') { stats().finished++; saveStats(true); }
        finished();
        // A book's next part follows on, but its last part doesn't run on into whatever was queued after it.
        const c = cur();
        if (c?.kind === 'part' && c === c.book.parts[c.book.parts.length - 1]) { P.playing = false; emit('state'); return; }
        next(true);
    });
    m.addEventListener('error', () => { if (m === active() && m.getAttribute('src')) onError(); });
}
wire(audio);

export function attachVideo(el) { video = el; wire(el); connect(el); applyVolume(); }

function stopOthers(keep) {
    for (const m of [audio, video]) {
        if (!m || m === keep) continue;
        m.pause();
        if (m.getAttribute('src')) { m.removeAttribute('src'); m.load(); }
    }
}

function load(autoplay = true, startAt = 0) {
    const c = cur();
    counted = false;
    lastT = null;
    const m = elFor(c);
    if (c && autoplay) ensureGraph();
    stopOthers(c ? m : null);
    if (!c) { P.playing = false; emit('track'); emit('state'); return; }
    m.pause();
    m.src = (c.kind === 'episode' && get(c.id)?.src) || c.src; // it may have been downloaded since it was queued
    applySpeed(m, c);
    P.pos = startAt || 0;
    P.len = c.len || 0;
    let seekTo = startAt;
    if (!seekTo && c.kind === 'episode' && store.settings.resumePodcasts) {
        const p = store.positions[c.id];
        if (p > 5 && (!c.len || p < c.len - 30)) seekTo = p;
    }
    if (seekTo) m.addEventListener('loadedmetadata', () => { try { m.currentTime = seekTo; } catch { /* not seekable */ } }, { once: true });
    applyVolume();
    if (autoplay) m.play().catch((err) => { if (err.name !== 'AbortError') console.warn('[player]', err.message); });
    else P.playing = false;
    if (c.kind === 'song' && autoplay) addHistory(c);
    else if ((c.kind === 'video' || c.kind === 'episode') && autoplay) noteRecent(`${c.kind}:${c.id}`);
    emit('track'); emit('state'); emit('queue');
    setMeta(c);
    saveSession(true);
}

function onError() {
    const c = cur();
    emit('error', c);
    errors++;
    if (errors < 4) setTimeout(() => { if (cur() === c) next(true); }, 1200);
    else { P.playing = false; emit('state'); }
}

/** at: where to start in the first item, in seconds. */
export function play(list, i = 0, { dj = null, at = 0 } = {}) {
    list = list.filter(Boolean);
    if (!list.length) return;
    i = Math.max(0, Math.min(i, list.length - 1));
    P.dj = dj;
    // A book always plays in order, whatever shuffle says.
    if (P.shuffle && list[i].kind !== 'part') {
        const first = list[i];
        P.queue = [first, ...shuffle(list.filter((_, k) => k !== i))];
        P.qi = 0;
    } else {
        P.queue = list.slice();
        P.qi = i;
    }
    load(true, at);
}

export function toggle() {
    const c = cur();
    if (!c) { emit('empty'); return; }
    const m = active();
    if (!m.getAttribute('src')) { load(true, P.pos); return; }
    if (m.paused) { ensureGraph(); m.play().catch(() => {}); }
    else m.pause();
}

export function next(auto = false) {
    if (!P.queue.length) return;
    // In a book part with chapters, next goes to the next chapter.
    const c = cur();
    if (!auto && c?.kind === 'part' && c.chs.length) {
        const k = chapterAt(c, P.pos);
        if (k + 1 < c.chs.length) { seek(c.chs[k + 1].s); return; }
    }
    if (!auto && cur()?.kind === 'song' && P.pos < 30) { stats().skips++; saveStats(true); }
    if (P.qi < P.queue.length - 1) P.qi++;
    else if (P.repeat) P.qi = 0;
    else {
        if (auto) { active().pause(); seek(0); }
        return;
    }
    load(true);
}

export function prev() {
    if (!P.queue.length) return;
    // In a book part with chapters, back restarts the chapter, or goes to the one before near its start.
    const c = cur();
    if (c?.kind === 'part' && c.chs.length) {
        const k = chapterAt(c, P.pos);
        if (P.pos - c.chs[k].s > 3 || k > 0) { seek(P.pos - c.chs[k].s > 3 ? c.chs[k].s : c.chs[k - 1].s); return; }
    }
    if (P.pos > 3 || P.qi === 0) { seek(0); return; }
    P.qi--;
    load(true);
}

export function jump(i) {
    if (i < 0 || i >= P.queue.length) return;
    P.qi = i;
    load(true);
}

export function seek(sec) {
    if (!Number.isFinite(sec)) return;
    lastT = null;
    sec = Math.max(0, sec);
    try { active().currentTime = sec; } catch { /* not loaded yet */ }
    P.pos = sec;
    emit('time');
}

export function enqueue(items) {
    if (!items.length) return;
    const wasEmpty = !cur();
    P.queue.push(...items);
    if (wasEmpty) { P.qi = P.queue.length - items.length; load(true); }
    else { emit('queue'); saveSession(true); }
}

export function setShuffle(on) {
    P.shuffle = on;
    if (on && P.queue.length > P.qi + 1) P.queue = P.queue.slice(0, P.qi + 1).concat(shuffle(P.queue.slice(P.qi + 1)));
    emit('state'); emit('queue'); saveSession(true);
}

export function setRepeat(on) { P.repeat = on; emit('state'); saveSession(true); }

export function applyVolume() {
    const v = Math.max(0, Math.min(100, Number(store.settings.volume ?? 70))) / 100;
    if (gain) {
        // Volume is applied after the analyser, so the aurora follows the music, not the volume knob.
        gain.gain.value = P.muted ? 0 : v;
        for (const m of [audio, video]) if (m) { m.volume = 1; m.muted = false; }
    } else {
        for (const m of [audio, video]) if (m) { m.volume = v; m.muted = P.muted; }
    }
}

// ─── audiobook speed ────────────────────────────────────────────────────────
export const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
export const bookSpeed = () => (SPEEDS.includes(store.settings.bookSpeed) ? store.settings.bookSpeed : 1);

/** Books play at the chosen speed, with the pitch kept; everything else at normal speed. */
function applySpeed(m, c) {
    const r = c?.kind === 'part' ? bookSpeed() : 1;
    m.defaultPlaybackRate = r;
    m.playbackRate = r;
    m.preservesPitch = true;
}

/** Changes the speed of what's playing, when it's a book. The setting itself is saved by the caller. */
export function speedChanged() { const c = cur(); if (c) applySpeed(elFor(c), c); }

export function setMuted(on) { P.muted = on; applyVolume(); emit('state'); }

/** Pause without losing the place (used when a video takes over the screen). */
export function pause() { active().pause(); }

function finished() {
    const c = cur();
    if (c?.kind === 'part') {
        // The last part ending finishes the book; any other part ending moves the place to the next.
        const parts = c.book.parts, i = parts.indexOf(c);
        store.books[c.book.id] = i === parts.length - 1 ? { done: true, at: Date.now() } : { p: parts[i + 1].id, t: 0, at: Date.now() };
        persist('books');
        emit('book', c.book);
        return;
    }
    if (c?.kind !== 'episode') return;
    delete store.positions[c.id];
    persist('positions');
    markPlayed(c, true);
    emit('played', c);
}

function onProgress() {
    const c = cur();
    if (!c) return;
    if (!counted && c.kind === 'song' && (P.pos >= 30 || (P.len && P.pos >= P.len * 0.5))) {
        counted = true;
        store.playCounts[c.id] = (store.playCounts[c.id] || 0) + 1;
        persist('playCounts');
    }
    savePosition(false);
    saveSession(false);
}

function stats() {
    if (!store.stats || typeof store.stats.total !== 'number') store.stats = normalizeStats(store.stats);
    return store.stats;
}

function addListen(c, d) {
    if (!c) return;
    const s = stats();
    const now = new Date();
    const day = dayKey(now);
    s.total += d;
    s.kinds[c.kind] = (s.kinds[c.kind] || 0) + d;
    if (c.kind === 'song') s.songs[c.id] = (s.songs[c.id] || 0) + d;
    s.days[day] = (s.days[day] || 0) + d;
    s.hours[now.getHours()] += d;
    s.weekdays[now.getDay()] += d;
    s.first ??= Date.now();
    saveStats(false);
}

function saveStats(force) {
    const now = Date.now();
    if (!force && now - lastStatsSave < 15000) return;
    lastStatsSave = now;
    persist('stats');
}

function savePosition(force) {
    const c = cur();
    if ((c?.kind !== 'episode' && c?.kind !== 'part') || P.pos < 1) return;
    const now = Date.now();
    if (!force && now - lastPosSave < 5000) return;
    lastPosSave = now;
    if (c.kind === 'part') {
        store.books[c.book.id] = { p: c.id, t: Math.floor(P.pos), at: now };
        persist('books');
        return;
    }
    store.positions[c.id] = Math.floor(P.pos);
    persist('positions');
}

function saveSession(force) {
    const now = Date.now();
    if (!force && now - lastSessionSave < 10000) return;
    lastSessionSave = now;
    store.session = {
        ids: P.queue.slice(0, 5000).map((x) => x.id), qi: P.qi, pos: Math.floor(P.pos),
        shuffle: P.shuffle, repeat: P.repeat, dj: P.dj,
    };
    persist('session');
}

/** Put back the queue from the last run, paused at the same place. */
export function restore(session, resolve) {
    if (!session || !Array.isArray(session.ids)) return;
    const target = session.ids[session.qi];
    const items = session.ids.map(resolve).filter(Boolean);
    if (!items.length) return;
    P.queue = items;
    P.qi = Math.max(0, items.findIndex((x) => x.id === target));
    P.shuffle = Boolean(session.shuffle);
    P.repeat = Boolean(session.repeat);
    P.dj = session.dj || null;
    const start = items[P.qi]?.id === target ? session.pos || 0 : 0;
    load(false, start);
}

function addHistory(c) {
    const id = c.album.id;
    store.history = [id, ...store.history.filter((h) => h !== id)].slice(0, 24);
    persist('history');
    noteRecent(`album:${id}`);
}

// ─── OS media controls ──────────────────────────────────────────────────────
function setMeta(c) {
    if (!('mediaSession' in navigator)) return;
    const art = artFor(c);
    navigator.mediaSession.metadata = new MediaMetadata({
        title: c.title, artist: c.who || '', album: c.from || '',
        // Chromium only accepts http(s)/data/blob artwork here; library art is media://.
        artwork: art.startsWith('data:') ? [{ src: art, sizes: '200x200' }] : [],
    });
}
function mediaState(s) { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = s; }
if ('mediaSession' in navigator) {
    const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* unsupported */ } };
    set('play', () => { if (!P.playing) toggle(); });
    set('pause', () => { if (P.playing) toggle(); });
    set('previoustrack', prev);
    set('nexttrack', () => next(false));
    set('seekto', (d) => seek(d.seekTime));
    set('seekbackward', (d) => seek(P.pos - (d.seekOffset || 10)));
    set('seekforward', (d) => seek(P.pos + (d.seekOffset || 10)));
}
