'use strict';
// The JSON store's sliced save: same file as a plain write, and never over a newer flush().
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JsonStore } = require('../src/main/store');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'metro-store-')), 'x.json');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('a large store is saved in slices and reads back the same', async () => {
    const file = tmpFile();
    const s = new JsonStore(file, { version: 2, items: {}, lastScan: null, empty: {} });
    for (let i = 0; i < 20000; i++) s.data.items[`/m/${i} "q".mp3`] = { id: `t${i}`, title: `song ${i}`, n: i };
    s.data.lastScan = { at: 5 };
    s.data.skip = undefined;
    assert.equal(await s.write(), true);
    assert.deepEqual(read(file), JSON.parse(JSON.stringify(s.data)));
    assert.ok(!fs.existsSync(`${file}.saving`));
});

test('saves asked for while one is writing are written after it', async () => {
    const file = tmpFile();
    const s = new JsonStore(file, { items: {} });
    for (let i = 0; i < 20000; i++) s.data.items[i] = { i };
    const first = s.write();
    s.data.items.late = { i: -1 };
    s.write();
    await first;
    while (s.writing) await s.writing;
    assert.deepEqual(read(file).items.late, { i: -1 });
});

test('a sliced save that started before flush() never replaces what flush() wrote', async () => {
    const file = tmpFile();
    const s = new JsonStore(file, { items: {}, mark: 'old' });
    for (let i = 0; i < 20000; i++) s.data.items[i] = { i };
    const pending = s.write();
    s.data.mark = 'new';
    s.flush();
    assert.equal(await pending, false);
    assert.equal(read(file).mark, 'new');
    assert.ok(!fs.existsSync(`${file}.saving`));
});
