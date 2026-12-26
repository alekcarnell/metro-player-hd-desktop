'use strict';
// Where each kind of media comes from, after Zune 4.8's collection settings. By default each
// library (music, videos, pictures, podcasts, audiobooks) has one location. "Manage separately"
// lets each one monitor any number of folders; "align folders" goes back to one each.
// No Electron imports, so the unit tests can load this file under plain Node.

const path = require('path');

const TYPES = ['music', 'videos', 'pictures', 'podcasts', 'audiobooks'];
/** The libraries each file kind (see paths.mediaKind) may come from. */
const KIND_TYPES = { audio: ['music', 'podcasts', 'audiobooks'], video: ['videos'], image: ['pictures'] };

const under = (p, d) => p === d || p.startsWith(d + path.sep);
const cleanList = (v) => [...new Set((Array.isArray(v) ? v : []).filter((p) => typeof p === 'string' && path.isAbsolute(p)))];

function normalize(raw) {
    const lib = { separate: Boolean(raw?.separate) };
    for (const t of TYPES) lib[t] = cleanList(raw?.[t]);
    if (!lib.separate) for (const t of TYPES) lib[t] = lib[t].slice(0, 1);
    return lib;
}

/**
 * Libraries from the older settings: one mixed list of monitored folders plus audiobook folders.
 * sys holds the system's own Music, Videos and Pictures folders; a monitored folder that is one of
 * them (or is named like one) joins that library only, any other one is read for all three, as before.
 */
function migrate({ folders = [], bookFolders = [] } = {}, sys = {}) {
    const lib = { separate: false, music: [], videos: [], pictures: [], podcasts: [], audiobooks: cleanList(bookFolders) };
    for (const f of cleanList(folders)) {
        const own = ['music', 'videos', 'pictures'].find((t) => sys[t] === f || path.basename(f).toLowerCase() === t);
        for (const t of own ? [own] : ['music', 'videos', 'pictures']) lib[t].push(f);
    }
    lib.separate = TYPES.some((t) => lib[t].length > 1);
    return lib;
}

/** Every folder to walk, once each. */
function roots(lib) {
    return [...new Set(TYPES.flatMap((t) => lib[t]))];
}

/** The library a file at p belongs to: the one with the deepest folder holding it. */
function typeOf(lib, p, kind) {
    let best = null, depth = -1;
    for (const t of KIND_TYPES[kind] || []) {
        for (const d of lib[t]) if (under(p, d) && d.length > depth) { best = t; depth = d.length; }
    }
    return best;
}

/** In one-location mode the folder replaces the library's location; managed separately, it's added. */
function setLocation(lib, type, p) {
    if (!TYPES.includes(type) || typeof p !== 'string' || !path.isAbsolute(p)) return lib;
    if (!lib.separate) lib[type] = [p];
    else if (!lib[type].includes(p)) lib[type].push(p);
    return lib;
}

function removeLocation(lib, type, p) {
    if (TYPES.includes(type)) lib[type] = lib[type].filter((f) => f !== p);
    return lib;
}

/** Back to one location per library: each keeps its first folder. */
function align(lib) {
    for (const t of TYPES) lib[t] = lib[t].slice(0, 1);
    lib.separate = false;
    return lib;
}

module.exports = { TYPES, normalize, migrate, roots, typeOf, setLocation, removeLocation, align };
