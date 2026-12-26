// The collection sent to the window: everything once, then only what changed (Library.forWindow),
// put back together on the window's side (mergeLibrary, sentSnapshot).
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
const { Library } = require('../src/main/library');
const { mergeLibrary, sentSnapshot } = await import('../src/renderer/js/model.js');

const rec = (id, extra = {}) => ({ id, kind: 'track', title: id, artist: 'a', albumArtist: 'a', album: 'x', genre: '', file: `${id}.mp3`, mtime: 5, size: 1, added: 1, artTry: 3, ...extra });
const ids = (snap) => Object.fromEntries(['tracks', 'books', 'videos', 'pictures'].map((k) => [k, snap[k].map((r) => r.id)]));

test('the window gets everything once, then only what changed, and ends up with what a full snapshot has', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-win-'));
    let bookFolders = [];
    const lib = new Library({ dataDir: dir, getFolders: () => ['/m'], getBookFolders: () => bookFolders });
    const items = lib.store.data.items = {
        '/m/A/1.mp3': rec('s1'), '/m/A/2.mp3': rec('s2'), '/m/B/1.mp3': rec('s3'),
        '/m/V/clip.mp4': { id: 'v1', kind: 'video', title: 'clip', folder: 'V', mtime: 1, size: 1, added: 1 },
    };
    lib.reindex();

    const first = lib.forWindow({ full: true });
    assert.equal(first.delta, false);
    assert.deepEqual(first.tracks.map((r) => r.id), ['s1', 's2', 's3']);
    // Fields the window doesn't use stay behind.
    assert.equal(first.tracks[0].mtime, undefined);
    assert.equal(first.tracks[0].artTry, undefined);
    assert.equal(first.tracks[0].file, undefined);
    assert.equal(first.tracks[0].dir, '/m/A');
    assert.ok(mergeLibrary(first));

    // Nothing changed: nothing goes across, and the window has nothing to rebuild.
    const none = lib.forWindow();
    assert.equal(none.delta, true);
    assert.deepEqual([none.tracks, none.videos, none.removed].map((l) => l.length), [0, 0, 0]);
    assert.equal(mergeLibrary(none), false);

    // A re-read file (new object), art filled in place, a file gone, a file added, a video's length found.
    items['/m/A/1.mp3'] = rec('s1', { title: 'renamed' });
    items['/m/A/2.mp3'].art = 'abc.jpg';
    delete items['/m/B/1.mp3'];
    items['/m/C/1.mp3'] = rec('s4');
    lib.reindex();
    items['/m/V/clip.mp4'].duration = 30;
    const d = lib.forWindow();
    assert.deepEqual(d.tracks.map((r) => r.id), ['s1', 's2', 's4']);
    assert.deepEqual(d.videos.map((r) => r.id), ['v1']);
    assert.deepEqual(d.removed, ['s3']);
    assert.ok(mergeLibrary(d));

    // A library setting moves a song to the audiobooks: it changes lists, keeping its file name.
    bookFolders = ['/m/C'];
    const moved = lib.forWindow();
    assert.deepEqual(moved.books.map((r) => [r.id, r.file, r.root]), [['s4', 's4.mp3', true]]);
    mergeLibrary(moved);

    const got = sentSnapshot();
    assert.deepEqual(ids(got), ids(lib.snapshot()));
    assert.equal(got.tracks.find((r) => r.id === 's1').title, 'renamed');
    assert.equal(got.tracks.find((r) => r.id === 's2').art, 'abc.jpg');
    assert.equal(got.videos[0].duration, 30);
    assert.deepEqual(got.roots, ['/m']);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the key says when the window\'s kept collection is still right, and the next update follows on from it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-key-'));
    let bookFolders = [];
    const lib = new Library({ dataDir: dir, getFolders: () => ['/m'], getBookFolders: () => bookFolders });
    const items = lib.store.data.items = { '/m/A/1.mp3': rec('s1'), '/m/A/2.mp3': rec('s2') };
    lib.reindex();
    const { key } = lib.forWindow({ full: true });
    assert.match(key, /^[0-9a-f]{40}$/);
    assert.equal(lib.forWindow().key, key, 'same records, same key');

    // Start-up with the right key: nothing is sent, and later changes come as updates from there.
    const hit = lib.forWindow({ have: key });
    assert.equal(hit.cached, true);
    assert.deepEqual([hit.tracks.length, hit.removed.length], [0, 0]);
    items['/m/A/2.mp3'].art = 'x.jpg';
    const after = lib.forWindow();
    assert.equal(after.delta, true);
    assert.deepEqual(after.tracks.map((r) => r.id), ['s2']);
    assert.notEqual(after.key, key);

    // Start-up never gets an update, even when something was sent before it (that never arrived).
    items['/m/A/1.mp3'].art = 'y.jpg';
    lib.forWindow();
    const boot = lib.forWindow({ full: true, have: null });
    assert.equal(boot.delta, false);
    assert.deepEqual(boot.tracks.map((r) => r.id), ['s1', 's2']);

    // A wrong key gets everything.
    const miss = lib.forWindow({ have: key });
    assert.equal(miss.cached, undefined);
    assert.equal(miss.delta, false);
    assert.deepEqual(miss.tracks.map((r) => r.id), ['s1', 's2']);

    // Each kind of change makes a new key: a re-read file, a file gone, a setting that refiles one.
    const keys = new Set([after.key]);
    items['/m/A/1.mp3'] = rec('s1', { mtime: 6 });
    lib.reindex(); keys.add(lib.forWindow().key);
    delete items['/m/A/1.mp3'];
    lib.reindex(); keys.add(lib.forWindow().key);
    bookFolders = ['/m/A']; keys.add(lib.forWindow().key);
    assert.equal(keys.size, 4);
    fs.rmSync(dir, { recursive: true, force: true });
});
