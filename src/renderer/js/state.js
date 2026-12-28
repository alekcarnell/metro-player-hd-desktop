// UI state (S) and the state saved in <userData>/state.json (store).

/** Where the device page's music starts. */
export function freshNav() { return { mview: 'artists', artist: null, album: null, playlist: null, plSort: null }; }

export const S = {
    pivot: 'collection', sub: 'music', artist: null, album: null,
    np: false, npMode: 'mosaic', mixFocus: null, compact: false, search: '',
    spane: 'collection', vfolder: 'all', folder: 0, pod: 0, devPod: null, book: null,
    scanning: false, scanText: '',
    synced: {}, // song id -> device keys it has been copied to ('device', 'phone', 'wifi:<phone id>')
    devs: [], dev: null, // every device (see devlist.js), and the one the device pivot shows
    devPls: {}, // device key -> the playlists on it, [{ id, name, ids: [song ids] or null when they aren't known }]
    dnav: freshNav(), // the device page's own music view and selection, like the collection's below
    downloads: {}, // episode id -> { done, total } in bytes while it downloads; total null when not known
    syncs: {}, // device key -> { done, total, id } for each running sync; id: the file last copied
    mview: 'artists', genre: null, playlist: null, plSort: null, // music view (ARTISTS … PLAYLISTS) and its selection
};

/** The music view and selection of the page showing: the device's own, or the collection's. */
export const place = () => (S.pivot === 'device' ? S.dnav : S);

export const store = {
    ratings: {}, pins: [], history: [], playCounts: {}, positions: {}, burn: [], session: null, stats: null, playlists: [],
    settings: {}, quickplay: null,
    books: {}, // book id -> { p: part id, t: seconds into it, at: when } or { done: true, at }
    libraries: { separate: false, music: [], videos: [], pictures: [], podcasts: [], audiobooks: [] },
    localPlayed: {}, // ids of played episodes from the podcasts library's folders
};

/** Quickplay history: something played as a whole (album, artist, playlist, genre, video, episode). */
export function noteRecent(ref) {
    const q = store.quickplay && typeof store.quickplay === 'object' ? store.quickplay : (store.quickplay = {});
    const list = Array.isArray(q.recent) ? q.recent.filter((x) => x && x.ref !== ref) : [];
    q.recent = [{ ref, at: Date.now() }, ...list].slice(0, 24);
    persist('quickplay');
}

/** Listening totals, all in seconds. Recorded from the moment this version first runs. */
export function emptyStats() {
    return {
        total: 0, kinds: { song: 0, episode: 0, video: 0 }, songs: {}, days: {},
        hours: Array(24).fill(0), weekdays: Array(7).fill(0), first: null, skips: 0, finished: 0,
    };
}

/** Fill in any field an older or damaged stats object is missing. */
export function normalizeStats(s) {
    const base = emptyStats();
    if (!s || typeof s !== 'object') return base;
    const out = { ...base, ...s, kinds: { ...base.kinds, ...(s.kinds || {}) } };
    if (!Array.isArray(out.hours) || out.hours.length !== 24) out.hours = base.hours;
    if (!Array.isArray(out.weekdays) || out.weekdays.length !== 7) out.weekdays = base.weekdays;
    if (!out.songs || typeof out.songs !== 'object') out.songs = {};
    if (!out.days || typeof out.days !== 'object') out.days = {};
    return out;
}

const pending = new Set();
let timer = null;

/** Save the named store keys to disk, batched. */
export function persist(...keys) {
    keys.forEach((k) => pending.add(k));
    clearTimeout(timer);
    timer = setTimeout(flush, 600);
}

export function flush() {
    clearTimeout(timer);
    if (!pending.size) return;
    const patch = {};
    for (const k of pending) patch[k] = store[k];
    pending.clear();
    window.metro.setState(patch);
}

export async function saveSettings(patch) {
    Object.assign(store.settings, patch);
    store.settings = await window.metro.setSettings(patch);
    return store.settings;
}

addEventListener('beforeunload', flush);
