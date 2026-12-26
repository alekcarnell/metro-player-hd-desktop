'use strict';
// Path and file-type helpers shared by the main process. No Electron imports,
// so the unit tests can load this file under plain Node.

const path = require('path');
const crypto = require('crypto');

const AUDIO = new Set(['.mp3', '.m4a', '.m4b', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wav']);
const VIDEO = new Set(['.mp4', '.m4v', '.webm', '.mov', '.mkv', '.ogv']);
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.avif']);

const MIME = {
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.m4b': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
    '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav',
    '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska', '.ogv': 'video/ogg',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
    '.webp': 'image/webp', '.bmp': 'image/bmp', '.avif': 'image/avif',
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8',
    '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

/** 'audio' | 'video' | 'image' | null, from the file extension. */
function mediaKind(file) {
    const ext = path.extname(file).toLowerCase();
    if (AUDIO.has(ext)) return 'audio';
    if (VIDEO.has(ext)) return 'video';
    if (IMAGE.has(ext)) return 'image';
    return null;
}

// Audiobooks: .m4b files, anything in a folder named like these (in a few languages), and
// files tagged with an audiobook genre. Folders chosen as audiobook folders count too (see Library).
const BOOK_DIR_RE = /^(audio[ _-]?books?|h(ö|oe)rb(ü|ue)ch(er)?|livres? audio|audio ?libros?|audio ?livros?)$/i;
const BOOK_GENRE_RE = /\baudio[ _-]?books?\b|\bh(ö|oe)rbuch/i;

/** True for an audio file that is (part of) an audiobook, judged by its path and genre tag. */
function isBookFile(file, genre = '') {
    return isBookDir(path.dirname(file)) || isBookTagged(file, genre);
}

/** The part of isBookFile that goes by the folder: one of the folders it's in is named like an audiobook folder. */
function isBookDir(dir) {
    return dir.split(/[\\/]/).some((d) => BOOK_DIR_RE.test(d));
}

/** The part of isBookFile that goes by the file itself: an .m4b, or an audiobook genre tag. */
function isBookTagged(file, genre = '') {
    return path.extname(file).toLowerCase() === '.m4b' || BOOK_GENRE_RE.test(String(genre || ''));
}

function mimeFor(file) {
    return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

/** Stable short id for a string (file path, feed URL, episode guid). */
function idFor(s) {
    return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
}

/** Resolve a URL path inside `root`, rejecting anything that escapes it. */
function safeJoin(root, urlPath) {
    const resolved = path.resolve(root, '.' + path.posix.normalize('/' + urlPath));
    return resolved === root || resolved.startsWith(root + path.sep) ? resolved : null;
}

/** A file or folder name that is valid on FAT/exFAT player storage. */
function safeName(s, fallback = 'Unknown') {
    const clean = String(s || '')
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
        .replace(/[. ]+$/g, '')
        .trim()
        .slice(0, 120);
    return clean || fallback;
}

/** Parse a Range header against a file size. Returns {start, end} or null. */
function parseRange(header, size) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
    if (!m || (m[1] === '' && m[2] === '')) return null;
    let start, end;
    if (m[1] === '') { // suffix range: last N bytes
        const n = Number(m[2]);
        start = Math.max(0, size - n);
        end = size - 1;
    } else {
        start = Number(m[1]);
        end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
    return { start, end };
}

module.exports = { AUDIO, VIDEO, IMAGE, BOOK_DIR_RE, mediaKind, isBookFile, isBookDir, isBookTagged, mimeFor, idFor, safeJoin, safeName, parseRange };
