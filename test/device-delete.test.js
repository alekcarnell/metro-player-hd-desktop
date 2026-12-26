'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { Devices, matchFiles } = require('../src/main/devices');
const { idFor } = require('../src/main/paths');
const { makeSelfSigned, fingerprint } = require('../src/main/selfcert');
const { WirelessSync, pairKey, pairProof } = require('../src/main/wireless');

const rec = (id, file, title) => ({ id, kind: 'track', file, size: 5, title, artist: 'X', albumArtist: 'X', album: 'Y', duration: 100 });

/** A device folder with the files given, scanned, and a collection of records whose files are in src. */
async function setUp(t, files, records, { root = 'player', own = {} } = {}) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-del-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const dev = path.join(tmp, root);
    for (const f of files) { fs.mkdirSync(path.dirname(path.join(dev, f)), { recursive: true }); fs.writeFileSync(path.join(dev, f), '12345'); }
    const paths = Object.fromEntries(records.map((r) => [r.id, own[r.id] ? path.join(dev, own[r.id]) : path.join(tmp, 'src', r.file)]));
    const library = {
        snapshot: () => ({ tracks: records, videos: [] }),
        recordFor: (id) => records.find((r) => r.id === id) || null,
        pathFor: (id) => paths[id] || null,
    };
    const tags = { 'Odd/thing.mp3': { artist: 'Nobody', album: 'Odds', title: 'Thing', duration: 7 } };
    const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async (p) => tags[path.relative(dev, p)] || null });
    devices.set('device', dev);
    await devices.scan('device');
    return { devices, dev, has: (f) => fs.existsSync(path.join(dev, f)) };
}

test('deleting from a USB device removes every copy, empty folders and nothing else', async (t) => {
    const { devices, has } = await setUp(t,
        ['Music/X/Y/a.mp3', 'Other/a.mp3', 'Music/X/Y/b.mp3', 'Music/Z/Q/c.mp3', 'Odd/thing.mp3', 'Odd/raw.mp3', 'clip.mp4'],
        [rec('a', 'a.mp3', 'A'), rec('b', 'b.mp3', 'B'), rec('c', 'c.mp3', 'C')]);
    const strangers = devices.strangers('device');
    assert.deepEqual(strangers.map((s) => [s.title, s.artist, s.duration]).sort(), [['Thing', 'Nobody', 7], ['raw', '', null]], 'songs only, titled by file name without tags');
    const thing = strangers.find((s) => s.title === 'Thing').id;

    const r = await devices.remove('device', ['a', 'c', thing, 'nope', '../../etc/passwd']);
    assert.deepEqual(r, { deleted: ['a', 'c', thing], failed: [], missing: ['nope', '../../etc/passwd'] });
    for (const f of ['Music/X/Y/a.mp3', 'Other/a.mp3', 'Music/Z', 'Odd/thing.mp3']) assert.ok(!has(f), f);
    for (const f of ['Music/X/Y/b.mp3', 'Odd/raw.mp3', 'clip.mp4', 'Music']) assert.ok(has(f), f);
    assert.deepEqual(devices.syncedMap().device, ['b']);
    // A quick check afterwards agrees.
    await devices.scan('device', () => {}, { full: false });
    assert.deepEqual(devices.syncedMap().device, ['b']);
    assert.deepEqual(devices.strangers('device').map((s) => s.title), ['raw']);
});

test('deleting never touches the collection’s own files', async (t) => {
    const records = [rec('a', 'a.mp3', 'A')];
    const { devices, dev, has } = await setUp(t, ['Music/X/Y/a.mp3'], records, { own: { a: 'Music/X/Y/a.mp3' } });
    assert.deepEqual(await devices.remove('device', ['a']), { deleted: [], failed: ['a'], missing: [] });
    // The same when the device file matched another copy in the collection.
    records.push({ ...rec(idFor(path.join(dev, 'Music/X/Y/a.mp3')), 'other.mp3', 'Other') });
    assert.deepEqual((await devices.remove('device', ['a'])).failed, ['a']);
    assert.ok(has('Music/X/Y/a.mp3'));
});

test('deleting waits its turn after a sync, and refuses when the device is gone', async (t) => {
    const { devices, dev, has } = await setUp(t, ['Music/X/Y/a.mp3', 'Music/X/Y/b.mp3'], [rec('a', 'a.mp3', 'A'), rec('b', 'b.mp3', 'B')]);
    const [, r] = await Promise.all([devices.sync('device', ['a', 'b']), devices.remove('device', ['a'])]);
    assert.deepEqual(r.deleted, ['a']);
    assert.ok(!has('Music/X/Y/a.mp3'));
    assert.deepEqual(devices.syncedMap().device, ['b']);
    fs.rmSync(dev, { recursive: true });
    await assert.rejects(devices.remove('device', ['b']), /isn’t connected/);
    assert.deepEqual(devices.syncedMap().device, ['b']);
});

test('deleting over Wi-Fi asks the phone, and believes only what it says went', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-del-'));
    const records = [rec('a', 'a.mp3', 'A'), rec('b', 'b.mp3', 'B')];
    const w = new WirelessSync({ dataDir: dir, name: 'd', port: 0, advertise: false, match: (files) => matchFiles(records, files) });
    await w.setEnabled(true);
    t.after(async () => { await w.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
    const id = makeSelfSigned({ commonName: 'P' });
    const post = (p, body) => new Promise((resolve, reject) => {
        const req = https.request({ host: '127.0.0.1', port: w.port, method: 'POST', path: p, key: id.key, cert: id.cert, rejectUnauthorized: false, agent: false }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
        req.on('error', reject);
        req.end(JSON.stringify(body));
    });
    const fps = [w.loadIdentity().fp, fingerprint(id.cert)];
    await post('/v1/pair', { v: 2, name: 'P', proof: pairProof(await pairKey(w.openPairing().code, ...fps), 'phone', ...fps) });
    const phoneId = w.info().phones[0].id;
    await assert.rejects(w.remove(phoneId, ['a']), /isn’t connected/);

    let text = '';
    const stream = https.request({ host: '127.0.0.1', port: w.port, path: '/v1/events', key: id.key, cert: id.cert, rejectUnauthorized: false, agent: false }, (res) => res.on('data', (c) => { text += c; }));
    stream.on('error', () => {});
    stream.end();
    const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok()); };
    await until(() => w.isConnected(phoneId));
    await assert.rejects(w.remove(phoneId, ['a']), /Still checking/);

    const song = (key, p, title) => ({ kind: 'song', key, path: p, size: 5, title });
    await post('/v1/inventory', { files: [{ ...song('', 'Music/a.mp3', 'A') }] });
    await assert.rejects(w.remove(phoneId, ['a']), /Update Metro Player/);

    await post('/v1/inventory', { files: [song('1', 'Music/a.mp3', 'A'), song('2', 'Download/a.mp3', 'A'), song('3', 'Music/b.mp3', 'B'), song('4', 'Music/odd.mp3', 'Odd')] });
    const [odd] = w.strangers(phoneId);
    assert.equal(odd.title, 'Odd');
    const asked = [];
    w.on('asking', (e) => asked.push(e.name));
    const job = () => JSON.parse(/event: delete\ndata: (.*)\n/.exec(text)[1]);

    const first = w.remove(phoneId, ['a', 'b', odd.id]);
    await until(() => /event: delete\ndata: .*\n/.test(text));
    assert.deepEqual(job().files.map((f) => f.key), ['1', '2', '3', '4']);
    await post('/v1/deleted', { job: job().job, deleted: ['1', '3'], asking: 2 });
    assert.deepEqual(asked, ['P']);
    assert.deepEqual(w.syncedMap()[`wifi:${phoneId}`], ['a'], 'one copy of a is still there');
    await post('/v1/deleted', { job: job().job, deleted: ['4'] });
    const r = await first;
    assert.deepEqual([r.deleted, r.failed], [['b', odd.id], ['a']]);
    assert.deepEqual(w.strangers(phoneId), []);

    // The phone goes away without answering.
    const second = w.remove(phoneId, ['a']);
    stream.destroy();
    assert.deepEqual((await second).failed, ['a']);
});
