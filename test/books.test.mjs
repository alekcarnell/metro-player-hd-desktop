// Audiobooks: which files are books, chapters from tags, books from folders, resume places.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

globalThis.addEventListener ??= () => {};
globalThis.localStorage ??= { getItem: () => null, setItem() {} };
globalThis.metro ??= new Proxy({}, { get: () => () => {} });
const require = createRequire(import.meta.url);
const { isBookFile, mediaKind, mimeFor } = require('../src/main/paths');
const { chapterList, Library } = require('../src/main/library');
const { M, buildLibrary, bookPlace, bookLeft, chapterAt } = await import('../src/renderer/js/model.js');
const { store } = await import('../src/renderer/js/state.js');

test('m4b is audio, and books are spotted by extension, folder name and genre', () => {
    assert.equal(mediaKind('Dune.m4b'), 'audio');
    assert.equal(mimeFor('Dune.m4b'), 'audio/mp4');
    assert.ok(isBookFile('/home/a/Music/Dune.m4b'));
    assert.ok(isBookFile('/home/a/Audiobooks/Herbert/Dune/01.mp3'));
    assert.ok(isBookFile('/home/a/Music/Audio Books/Dune/01.mp3'));
    assert.ok(isBookFile('/home/a/Hörbücher/Dune/01.mp3'));
    assert.ok(isBookFile('/home/a/Music/Dune/01.mp3', 'Audiobook'));
    assert.ok(!isBookFile('/home/a/Music/Band/Record/01.mp3', 'Rock'));
    assert.ok(!isBookFile('/home/a/Music/Audiobooks Live/01.mp3'));
});

test('chapterList converts timescales, sorts, and drops single chapters', () => {
    assert.deepEqual(chapterList([
        { title: 'Two', start: 6000, timeScale: 1000 },
        { title: 'One', start: 0, timeScale: 1000 },
        { title: 'Three', start: 12.25 },
    ]), [{ t: 'One', s: 0 }, { t: 'Two', s: 6 }, { t: 'Three', s: 12.3 }]);
    assert.deepEqual(chapterList([{ title: 'Only', start: 0 }]), []);
    assert.deepEqual(chapterList(undefined), []);
    // Nero lists count in 100 ns units.
    assert.deepEqual(chapterList([{ title: 'a', start: 0, timeScale: 1e7 }, { title: 'b', start: 3e8, timeScale: 1e7 }]).map((c) => c.s), [0, 30]);
});

let n = 0;
const part = (dir, file, extra = {}) => ({
    id: `b${n++}`, kind: 'book', title: file.replace(/\.\w+$/, ''), file, artist: 'Frank Herbert', albumArtist: 'Frank Herbert',
    album: 'Dune', trackNo: null, discNo: null, duration: 600, added: 1, dir, root: false, chapters: [], ...extra,
});

test('a folder is one book; parts follow disc, track and file name; CD folders join', () => {
    buildLibrary({ tracks: [], videos: [], pictures: [], roots: [], books: [
        part('/ab/Dune/CD 2', '01 Part.mp3'),
        part('/ab/Dune/CD 1', '10 Part.mp3'),
        part('/ab/Dune/CD 1', '2 Part.mp3'),
        part('/ab/Emma', 'Emma.m4b', { album: 'Emma', artist: 'Jane Austen', albumArtist: 'Jane Austen', duration: 100,
            chapters: [{ t: 'Volume I', s: 0 }, { t: '', s: 40 }] }),
    ] });
    assert.equal(M.books.length, 2);
    const [dune, emma] = M.books;
    assert.equal(dune.title, 'Dune');
    assert.deepEqual(dune.parts.map((p) => p.title), ['2 Part', '10 Part', '01 Part']);
    assert.deepEqual(dune.parts.map((p) => p.at), [0, 600, 1200]);
    assert.equal(dune.len, 1800);
    assert.deepEqual(dune.chapters.map((c) => c.title), ['2 Part', '10 Part', '01 Part']);
    // An .m4b's own chapters are the book's; an untitled one gets a number.
    assert.deepEqual(emma.chapters.map((c) => [c.title, c.start]), [['Volume I', 0], ['chapter 2', 40]]);
    assert.equal(chapterAt(emma.parts[0], 39), 0);
    assert.equal(chapterAt(emma.parts[0], 40), 1);
});

test('files loose in an audiobook folder are a book per album tag', () => {
    buildLibrary({ tracks: [], videos: [], pictures: [], roots: [], books: [
        part('/home/a/Audiobooks', 'Dune.m4b', { root: true }),
        part('/home/a/Audiobooks', 'Emma.m4b', { root: true, album: 'Emma' }),
        part('/home/a/Audiobooks', 'Untagged.m4b', { root: true, album: 'Unknown Album' }),
    ] });
    assert.deepEqual(M.books.map((b) => b.title), ['Dune', 'Emma', 'Untagged']);
});

test('a book resumes at its saved part and second, and starts over once finished', () => {
    buildLibrary({ tracks: [], videos: [], pictures: [], roots: [], books: [part('/ab/X', '1.mp3'), part('/ab/X', '2.mp3')] });
    const [b] = M.books;
    store.books = {};
    assert.deepEqual(bookPlace(b), { i: 0, t: 0 });
    assert.equal(bookLeft(b), null);
    store.books[b.id] = { p: b.parts[1].id, t: 100, at: 1 };
    assert.deepEqual(bookPlace(b), { i: 1, t: 100 });
    assert.equal(bookLeft(b), 500);
    store.books[b.id] = { done: true, at: 1 };
    assert.deepEqual(bookPlace(b), { i: 0, t: 0 });
});

test('the library files audio under an audiobook folder as books, and re-reads files whose kind changed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-books-'));
    let bookFolders = [];
    const lib = new Library({ dataDir: dir, getFolders: () => ['/m'], getBookFolders: () => bookFolders });
    const rec = (id, kind) => ({ id, kind, title: id, artist: 'a', albumArtist: 'a', album: 'x', genre: '', mtime: 5, size: 1, added: 1 });
    lib.store.data.items = { '/m/Books/Dune/1.mp3': rec('s1', 'track'), '/m/Band/1.mp3': rec('s2', 'track') };
    lib.reindex();
    assert.equal(lib.reclassify(), 0);
    assert.equal(lib.snapshot().books.length, 0);
    bookFolders = ['/m/Books'];
    assert.equal(lib.reclassify(), 1);
    assert.equal(lib.store.data.items['/m/Books/Dune/1.mp3'].mtime, -1);
    const snap = lib.snapshot();
    assert.deepEqual(snap.books.map((b) => b.id), ['s1']);
    assert.deepEqual(snap.tracks.map((t) => t.id), ['s2']);
    assert.equal(lib.pathFor('s1', 'book'), '/m/Books/Dune/1.mp3');
    assert.equal(lib.pathFor('s1', 'track'), '/m/Books/Dune/1.mp3');
    fs.rmSync(dir, { recursive: true, force: true });
});
