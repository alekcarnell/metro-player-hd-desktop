'use strict';
// Where covers come from: loose files each have their own, and one added later is noticed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Library } = require('../src/main/library');

const jpeg = (n) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, 0, 0, 0]);

/** An MP3 of nothing but tags: a title, and a picture when there's one. */
function mp3(title, pic) {
    const frame = (id, body) => {
        const h = Buffer.alloc(10);
        h.write(id, 0, 'latin1');
        h.writeUInt32BE(body.length, 4);
        return Buffer.concat([h, body]);
    };
    const frames = [frame('TIT2', Buffer.from(`\0${title}`, 'latin1'))];
    if (pic) frames.push(frame('APIC', Buffer.concat([Buffer.from('\0image/jpeg\0\x03\0', 'latin1'), pic])));
    const body = Buffer.concat(frames), head = Buffer.from('ID3\x03\0\0\0\0\0\0', 'latin1');
    for (let i = 0; i < 4; i++) head[6 + i] = (body.length >> (7 * (3 - i))) & 0x7f;
    return Buffer.concat([head, body, Buffer.alloc(64)]);
}

function shelf(t) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-covers-'));
    const root = path.join(tmp, 'Books');
    const put = (rel, data) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
    const libs = { separate: true, music: [], videos: [], pictures: [], podcasts: [], audiobooks: [root] };
    const lib = new Library({ dataDir: path.join(tmp, 'data'), getLibraries: () => libs });
    // The byte that tells one test picture from another; null without art.
    const art = (rel) => { const a = lib.store.data.items[path.join(root, rel)]?.art; return a ? fs.readFileSync(lib.artPath(a))[4] : null; };
    const settle = async () => { do await new Promise((r) => setTimeout(r, 5)); while (lib.scanning || lib.artChecking); };
    const scan = async (opts) => { await lib.scan(opts); await settle(); };
    t.after(() => { lib.flush(); fs.rmSync(tmp, { recursive: true, force: true }); });
    return { lib, root, put, art, scan };
}

test('books loose in the audiobooks folder each keep their own cover', async (t) => {
    const { lib, root, put, art, scan } = shelf(t);
    for (let i = 1; i <= 12; i++) put(`Book ${i}.mp3`, mp3(`Book ${i}`, i === 7 || i === 8 ? null : jpeg(i)));
    put('Book 8.jpg', jpeg(80));
    await scan();
    for (let i = 1; i <= 12; i++) assert.equal(art(`Book ${i}.mp3`), i === 7 ? null : i === 8 ? 80 : i, `book ${i}`);

    // What an older version did with them is put right.
    const items = lib.store.data.items;
    const one = items[path.join(root, 'Book 1.mp3')].art;
    for (const n of [2, 3]) items[path.join(root, `Book ${n}.mp3`)].art = one;
    lib.store.data.version = 2;
    lib.flush();
    const again = new Library({ dataDir: path.dirname(lib.store.file), getLibraries: lib.getLibraries });
    assert.deepEqual(Object.keys(again.store.data.items).filter((p) => again.store.data.items[p].mtime === -1).map((p) => path.basename(p)).sort(),
        ['Book 1.mp3', 'Book 2.mp3', 'Book 3.mp3']);
    await again.scan({ full: false });
    const seen = (n) => fs.readFileSync(again.artPath(again.store.data.items[path.join(root, `Book ${n}.mp3`)].art))[4];
    assert.deepEqual([1, 2, 3, 4].map(seen), [1, 2, 3, 4]);
    again.flush();
});

test('a cover put in a book’s folder later is picked up by the next quick scan', async (t) => {
    const { lib, put, art, scan } = shelf(t);
    put('Jane Doe/Bare/01.mp3', mp3('One'));
    put('Jane Doe/Bare/02.mp3', mp3('Two'));
    put('Set/CD 1/01.mp3', mp3('One'));
    put('Scanned/01.mp3', mp3('One'));
    put('Scanned/Scans/back.jpg', jpeg(1));
    put('Loose.mp3', mp3('Loose'));
    await scan();
    for (const f of ['Jane Doe/Bare/01.mp3', 'Set/CD 1/01.mp3', 'Scanned/01.mp3', 'Loose.mp3']) assert.equal(art(f), null, f);
    await new Promise((r) => setTimeout(r, 20)); // folder dates move
    put('Jane Doe/Bare/cover.jpg', jpeg(2));
    put('Set/folder.jpg', jpeg(3));
    put('Scanned/Scans/front.jpg', jpeg(4));
    put('Loose.jpg', jpeg(5));
    let told = 0;
    lib.on('changed', () => told++);
    await scan({ full: false });
    assert.deepEqual(['Jane Doe/Bare/01.mp3', 'Jane Doe/Bare/02.mp3', 'Set/CD 1/01.mp3', 'Scanned/01.mp3', 'Loose.mp3'].map(art), [2, 2, 3, 4, 5]);
    assert.ok(told, 'and the window is told');
    // Nothing left to look for: a scan with nothing new doesn't look again.
    lib.folderCover = () => { throw new Error('looked again'); };
    await scan({ full: false });
});
