'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeSelfSigned, fingerprint } = require('../src/main/selfcert');
const { WirelessSync, pairKey, pairProof, newCode, normCode, formatCode, sameHex, lanAddresses, CODE_ALPHABET, MAX_TRIES, PAIR_TTL_MS } = require('../src/main/wireless');

/** A side's proof for a code, as the phone works it out. */
const proofOf = async (code, role, desktopFp, phoneFp) => pairProof(await pairKey(code, desktopFp, phoneFp), role, desktopFp, phoneFp);

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'metro-wireless-'));

/** A pretend phone: its own certificate, and requests that report the desktop's fingerprint. */
function phone() {
    const id = makeSelfSigned({ commonName: 'Test phone' });
    return {
        identity: id,
        fp: fingerprint(id.cert),
        request(port, method, p, body, { withCert = true } = {}) {
            return new Promise((resolve, reject) => {
                const req = https.request({
                    host: '127.0.0.1', port, method, path: p,
                    ...(withCert ? { key: id.key, cert: id.cert } : {}),
                    rejectUnauthorized: false, // the test checks the fingerprint instead, as the phone will
                    agent: false,
                    headers: body ? { 'Content-Type': 'application/json' } : {},
                }, (res) => {
                    const serverFp = fingerprint(res.socket.getPeerCertificate().raw);
                    let data = '';
                    res.on('data', (c) => { data += c; });
                    res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data), serverFp }));
                });
                req.on('error', reject);
                req.end(body ? JSON.stringify(body) : undefined);
            });
        },
    };
}

async function desktop(t, opts = {}) {
    const dir = tmpDir();
    const w = new WirelessSync({ dataDir: dir, name: 'test-desktop', port: 0, advertise: false, ...opts });
    await w.setEnabled(true);
    t.after(async () => { await w.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
    return { w, dir };
}

test('selfcert makes a valid, self-signed P-256 certificate', () => {
    const { key, cert } = makeSelfSigned({ commonName: 'Metro Player', now: new Date('2026-12-19T12:00:00Z') });
    const x = new crypto.X509Certificate(cert);
    assert.equal(x.subject, 'CN=Metro Player');
    assert.equal(x.issuer, 'CN=Metro Player');
    assert.equal(x.ca, false);
    assert.ok(x.verify(x.publicKey), 'signed by its own key');
    assert.ok(x.checkPrivateKey(crypto.createPrivateKey(key)));
    assert.equal(new Date(x.validTo).getUTCFullYear(), 2046);
    assert.match(fingerprint(cert), /^[0-9a-f]{64}$/);
    assert.equal(fingerprint(cert), fingerprint(x.raw));
});

test('selfcert uses GeneralizedTime from 2050', () => {
    const x = new crypto.X509Certificate(makeSelfSigned({ years: 30, now: new Date('2026-06-01T00:00:00Z') }).cert);
    assert.equal(new Date(x.validTo).getUTCFullYear(), 2056);
});

test('pairing codes are 10 unambiguous characters, typed with or without the dash', () => {
    assert.equal(CODE_ALPHABET.length, 30);
    assert.doesNotMatch(CODE_ALPHABET, /[01OIL]/, 'nothing that can be misread');
    const seen = new Set();
    for (let i = 0; i < 300; i++) {
        const c = newCode();
        assert.match(c, /^[2-9A-HJKMNP-TV-Z]{10}$/);
        for (const ch of c) seen.add(ch);
    }
    assert.equal(seen.size, 30, 'every character gets used');
    assert.equal(formatCode('ABCDE12345'), 'ABCDE-12345');
    assert.equal(normCode(' abcde-2345x '), 'ABCDE2345X');
});

test('proofs depend on the code, the role and both fingerprints', async () => {
    const d = 'a'.repeat(64), p = 'b'.repeat(64);
    const base = await proofOf('ABCDE12345', 'phone', d, p);
    assert.equal(await proofOf('abcde-12345', 'phone', d, p), base, 'typed form gives the same proof');
    assert.notEqual(await proofOf('ABCDE12346', 'phone', d, p), base);
    assert.notEqual(await proofOf('ABCDE12345', 'desktop', d, p), base);
    assert.notEqual(await proofOf('ABCDE12345', 'phone', 'c'.repeat(64), p), base);
    assert.notEqual(await proofOf('ABCDE12345', 'phone', d, 'c'.repeat(64)), base);
    // The phone app's PairingTest has the same two values, so the two sides are known to agree.
    assert.equal(base, '2add25cc5cbf453db1585759e69a7e530cd3b607778c6bd2d22dd60e8b1abaf5');
    assert.equal(await proofOf('ABCDE12345', 'desktop', d, p), 'dbdc58cd9b439e9549c5c02657a5d18bc09ab51b659885d12cd9a0f4a435607f');
    assert.ok(sameHex(base, base.toUpperCase()));
    assert.ok(!sameHex(base, 'zz'));
    assert.ok(!sameHex(undefined, base));
});

test('lanAddresses keeps the home network and skips loopback, containers and link-local', () => {
    const v4 = (address, internal = false) => ({ family: 'IPv4', address, internal });
    const got = lanAddresses({
        lo: [v4('127.0.0.1', true)],
        docker0: [v4('172.17.0.1')],
        virbr0: [v4('192.168.122.1')],
        tailscale0: [v4('100.64.0.2')],
        zz9: [v4('10.9.0.1')],
        wlp3s0: [v4('192.168.1.20'), { family: 'IPv6', address: 'fe80::1', internal: false }],
        enp4s0: [v4('169.254.10.10')],
    });
    assert.deepEqual(got, ['192.168.1.20', '10.9.0.1']);
});

test('a phone pairs with the code, then pings; strangers are refused', async (t) => {
    const { w, dir } = await desktop(t);
    const port = w.port;
    const ph = phone();
    const desktopFp = w.loadIdentity().fp;

    let r = await ph.request(port, 'GET', '/v1/hello');
    assert.equal(r.status, 200);
    assert.equal(r.serverFp, desktopFp, 'the phone sees the desktop’s certificate');
    assert.deepEqual({ ...r.body, id: undefined }, { app: 'metro-player', protocol: 1, pair: 2, id: undefined, name: 'test-desktop', paired: false, pairing: false });

    r = await ph.request(port, 'GET', '/v1/ping');
    assert.equal(r.status, 401);

    // Not pairing yet.
    r = await ph.request(port, 'POST', '/v1/pair', { v: 2, name: 'Pixel', proof: '0'.repeat(64) });
    assert.equal(r.status, 409);

    const events = [];
    w.on('pairing', (e) => events.push(e));
    const session = w.openPairing();
    assert.match(session.code, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);

    // No client certificate: can't pair.
    r = await ph.request(port, 'POST', '/v1/pair', { v: 2, name: 'Pixel', proof: '0'.repeat(64) }, { withCert: false });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'client-certificate-required');

    const proof = await proofOf(session.code, 'phone', r.serverFp, ph.fp);
    r = await ph.request(port, 'POST', '/v1/pair', { v: 2, name: 'Pixel\u0000 6', proof });
    assert.equal(r.status, 200);
    assert.equal(r.body.name, 'test-desktop');
    assert.equal(r.body.proof, await proofOf(session.code, 'desktop', desktopFp, ph.fp), 'the desktop proves it knows the code too');
    assert.deepEqual(events, [{ state: 'paired', name: 'Pixel 6' }]);
    assert.equal(w.info().pairing, false, 'a code works once');
    assert.equal(w.info().phones[0].name, 'Pixel 6');
    assert.equal(w.info().phones[0].fp, undefined, 'fingerprints stay in the main process');

    r = await ph.request(port, 'GET', '/v1/ping');
    assert.deepEqual([r.status, r.body], [200, { ok: true, name: 'test-desktop' }]);
    r = await ph.request(port, 'GET', '/v1/hello');
    assert.equal(r.body.paired, true);

    // Another phone without pairing gets nothing.
    r = await phone().request(port, 'GET', '/v1/ping');
    assert.equal(r.status, 401);

    // Pairing survives a restart, with the same certificate.
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'wireless.json'), 'utf8'));
    assert.equal(saved.phones.length, 1);
    assert.equal((fs.statSync(path.join(dir, 'wireless', 'key.pem')).mode & 0o777), 0o600);
    await w.stop();
    const w2 = new WirelessSync({ dataDir: dir, name: 'test-desktop', port: 0, advertise: false });
    await w2.start();
    t.after(() => w2.stop());
    r = await ph.request(w2.port, 'GET', '/v1/ping');
    assert.equal(r.status, 200);
    assert.equal(r.serverFp, desktopFp);

    // Forget: refused from then on.
    assert.ok(w2.forget(w2.info().phones[0].id));
    r = await ph.request(w2.port, 'GET', '/v1/ping');
    assert.equal(r.status, 401);
});

test('a phone can unpair itself', async (t) => {
    const { w } = await desktop(t);
    const ph = phone();
    const session = w.openPairing();
    let r = await ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'P', proof: await proofOf(session.code, 'phone', w.loadIdentity().fp, ph.fp) });
    assert.equal(r.status, 200);
    r = await ph.request(w.port, 'POST', '/v1/unpair', {});
    assert.deepEqual([r.status, r.body], [200, { ok: true }]);
    assert.equal(w.info().phones.length, 0);
    r = await ph.request(w.port, 'POST', '/v1/unpair', {});
    assert.equal(r.status, 401);
});

test('the server is announced over mDNS while it runs', async (t) => {
    const { Bonjour } = require('bonjour-service');
    const { w } = await desktop(t, { advertise: true });
    const b = new Bonjour();
    t.after(() => b.destroy());
    const found = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('not found')), 5000);
        b.find({ type: 'metroplayer' }, (svc) => {
            if (svc.txt?.id === w.store.data.id) { clearTimeout(timer); resolve(svc); }
        });
    });
    assert.equal(found.port, w.port);
    assert.deepEqual(found.txt, { v: '1', id: w.store.data.id, n: 'test-desktop' });
});

test('wrong codes count, and the code stops working after too many', async (t) => {
    const { w } = await desktop(t);
    const ph = phone();
    const events = [];
    w.on('pairing', (e) => events.push(e));
    const session = w.openPairing();
    for (let i = 0; i < MAX_TRIES; i++) {
        const r = await ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'x', proof: await proofOf('WRONG00000', 'phone', w.loadIdentity().fp, ph.fp) });
        assert.equal(r.status, 403);
    }
    assert.deepEqual(events, [{ state: 'locked' }]);
    const r = await ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'x', proof: await proofOf(session.code, 'phone', w.loadIdentity().fp, ph.fp) });
    assert.equal(r.status, 409, 'even the right code is refused once locked');
});

test('a proof made for another desktop certificate is refused (someone in the middle)', async (t) => {
    const { w } = await desktop(t);
    const ph = phone();
    const session = w.openPairing();
    const otherFp = fingerprint(makeSelfSigned().cert);
    const r = await ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'x', proof: await proofOf(session.code, 'phone', otherFp, ph.fp) });
    assert.equal(r.status, 403);
});

test('wrong codes sent all at once count too', async (t) => {
    const { w } = await desktop(t);
    const session = w.openPairing();
    const phones = Array.from({ length: MAX_TRIES * 3 }, phone);
    const wrong = await Promise.all(phones.map((ph) => ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'x', proof: '0'.repeat(64) })));
    assert.equal(wrong.filter((r) => r.status === 403).length, MAX_TRIES, 'no more than the limit are looked at');
    const ph = phone();
    const r = await ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'x', proof: await proofOf(session.code, 'phone', w.loadIdentity().fp, ph.fp) });
    assert.equal(r.status, 409);
});

test('a code pairs one phone, even when two send it at once', async (t) => {
    const { w } = await desktop(t);
    const session = w.openPairing();
    const both = await Promise.all([phone(), phone()].map(async (ph) => ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: ph.fp.slice(0, 8), proof: await proofOf(session.code, 'phone', w.loadIdentity().fp, ph.fp) })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal(w.info().phones.length, 1);
});

test('a phone app from before the slow hash is told to update, and doesn’t use up a try', async (t) => {
    const { w } = await desktop(t);
    const session = w.openPairing();
    const ph = phone();
    for (let i = 0; i <= MAX_TRIES; i++) {
        const r = await ph.request(w.port, 'POST', '/v1/pair', { name: 'x', proof: '0'.repeat(64) });
        assert.deepEqual([r.status, r.body.error], [426, 'update-needed']);
    }
    const r = await ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'x', proof: await proofOf(session.code, 'phone', w.loadIdentity().fp, ph.fp) });
    assert.equal(r.status, 200);
});

test('codes expire', async (t) => {
    let now = 1_000_000;
    const { w } = await desktop(t, { now: () => now });
    const ph = phone();
    const session = w.openPairing();
    now += PAIR_TTL_MS + 1;
    const r = await ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'x', proof: await proofOf(session.code, 'phone', w.loadIdentity().fp, ph.fp) });
    assert.equal(r.status, 409);
    assert.equal(w.info().pairing, false);
});

test('oversized and malformed bodies are rejected', async (t) => {
    const { w } = await desktop(t);
    const ph = phone();
    w.openPairing();
    let r = await ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'x'.repeat(5000), proof: '' });
    assert.equal(r.status, 413);
    r = await ph.request(w.port, 'GET', '/nope');
    assert.equal(r.status, 401, 'unknown paths look the same as unpaired ones to strangers');
});

test('turning wireless sync off closes the server and is remembered', async (t) => {
    const { w, dir } = await desktop(t);
    assert.equal(w.info().running, true);
    await w.setEnabled(false);
    assert.equal(w.info().running, false);
    assert.equal(w.port, null);
    assert.throws(() => w.openPairing(), /Turn on wireless sync/);
    assert.equal(new WirelessSync({ dataDir: dir }).enabled, false);
});

// ─── syncing ────────────────────────────────────────────────────────────────

/** A paired pretend phone on a desktop whose collection is a few real files. */
async function pairedWithMedia(t) {
    const dir = tmpDir();
    const media = {};
    for (const [id, name, body] of [['s1', 'one.mp3', 'x'.repeat(1000)], ['s2', 'two.flac', 'y'.repeat(50)], ['v1', 'clip.mp4', 'z'.repeat(10)]]) {
        const file = path.join(dir, name);
        fs.writeFileSync(file, body);
        media[id] = { file, rec: { id, kind: id[0] === 'v' ? 'video' : 'track', size: body.length, title: name, artist: 'AC/DC', albumArtist: 'AC/DC', album: 'Live: 1992' } };
    }
    const { w } = await desktop(t, { media: (id) => media[id] || null });
    const ph = phone();
    const session = w.openPairing();
    await ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'P', proof: await proofOf(session.code, 'phone', w.loadIdentity().fp, ph.fp) });
    const phoneId = w.info().phones[0].id;
    return { w, ph, phoneId, media };
}

function raw(port, p, id, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = https.request({ host: '127.0.0.1', port, path: p, key: id.key, cert: id.cert, rejectUnauthorized: false, agent: false, headers }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
        req.end();
    });
}

test('dropping songs on a phone queues them, and the phone downloads only those', async (t) => {
    const { w, ph, phoneId } = await pairedWithMedia(t);
    let r = w.queue(phoneId, ['s1', 'v1', 'nope', 's1']);
    assert.deepEqual(r, { queued: 2, already: 1, lists: 0, connected: false, name: 'P' });

    r = await ph.request(w.port, 'GET', '/v1/queue');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.items.map((i) => [i.id, i.kind, i.path, i.size]), [
        ['s1', 'song', 'Music/AC_DC/Live_ 1992/one.mp3', 1000],
        ['v1', 'video', 'Videos/clip.mp4', 10],
    ]);

    const id = ph.identity;
    let f = await raw(w.port, '/v1/file/s1', id);
    assert.equal(f.status, 200);
    assert.equal(f.body.length, 1000);
    f = await raw(w.port, '/v1/file/s1', id, { Range: 'bytes=600-' });
    assert.equal(f.status, 206, 'a broken download carries on');
    assert.equal(f.body.length, 400);
    f = await raw(w.port, '/v1/file/s2', id);
    assert.equal(f.status, 404, 'not queued, so not served');
    f = await raw(w.port, '/v1/file/s1', makeSelfSigned());
    assert.equal(f.status, 401, 'other phones get nothing');

    const progress = [];
    w.on('progress', (p) => progress.push([p.id, p.result, p.left]));
    r = await ph.request(w.port, 'POST', '/v1/done', { id: 's1', result: 'copied' });
    assert.deepEqual(r.body, { ok: true, left: 1 });
    r = await ph.request(w.port, 'POST', '/v1/done', { id: 'v1', result: 'failed', error: 'Phone is full' });
    assert.deepEqual(progress, [['s1', 'copied', 1], ['v1', 'failed', 0]]);
    assert.deepEqual(w.syncedMap(), { [`wifi:${phoneId}`]: ['s1'] });
    assert.equal(w.info().phones[0].lastError, 'Phone is full');
    f = await raw(w.port, '/v1/file/s1', id);
    assert.equal(f.status, 404, 'done, so no longer served');
});

test('pictures dropped on a phone are queued with their folder, and recognised in its list', async (t) => {
    const { matchFiles } = require('../src/main/devices');
    const { w, ph, phoneId, media } = await pairedWithMedia(t);
    const file = path.join(tmpDir(), 'a.jpg');
    fs.writeFileSync(file, 'jpeg!');
    const rec = { id: 'p1', kind: 'picture', name: 'a.jpg', folder: 'Trips / Rome', size: 5 };
    media.p1 = { file, rec };
    assert.equal(w.queue(phoneId, ['p1']).queued, 1);
    const r = await ph.request(w.port, 'GET', '/v1/queue');
    assert.deepEqual(r.body.items.map((i) => [i.id, i.kind, i.path, i.size]), [['p1', 'picture', 'Pictures/Trips/Rome/a.jpg', 5]]);
    const f = await raw(w.port, '/v1/file/p1', ph.identity);
    assert.equal(f.headers['content-type'], 'image/jpeg');
    assert.deepEqual(matchFiles([rec], [{ kind: 'picture', path: 'Pictures/Metro Player/Trips/Rome/a.jpg', size: 5 }]), ['p1']);
    assert.deepEqual(matchFiles([rec], [{ kind: 'picture', path: 'Pictures/a.jpg', size: 6 }]), []);
});

test('audiobooks are queued with their folder, once the phone app says it takes them', async (t) => {
    const { matchFiles } = require('../src/main/devices');
    const { w, ph, phoneId, media } = await pairedWithMedia(t);
    const file = path.join(tmpDir(), '01.mp3');
    fs.writeFileSync(file, 'book!');
    const rec = { id: 'b1', kind: 'book', file: '01.mp3', title: 'One', subdir: path.join('Herbert', 'Dune'), size: 5 };
    media.b1 = { file, rec };
    assert.throws(() => w.queue(phoneId, ['b1']), /Update Metro Player on P/);
    assert.equal(w.queue(phoneId, ['s1']).queued, 1, 'songs still go');
    await ph.request(w.port, 'POST', '/v1/inventory', { files: [], books: true });
    assert.equal(w.queue(phoneId, ['b1']).queued, 1);
    const r = await ph.request(w.port, 'GET', '/v1/queue');
    assert.deepEqual(r.body.items.slice(1).map((i) => [i.id, i.kind, i.path]), [['b1', 'book', 'Audiobooks/Herbert/Dune/01.mp3']]);
    assert.deepEqual(matchFiles([rec], [{ kind: 'book', path: 'Audiobooks/Metro Player/Herbert/Dune/01.mp3', size: 5 }]), ['b1']);
});

test('episodes and covers go over Wi-Fi, once the phone app says it takes them', async (t) => {
    const { matchFiles } = require('../src/main/devices');
    const { w, ph, phoneId, media } = await pairedWithMedia(t);
    const dir = tmpDir(), file = path.join(dir, '2026-12-15 One.mp3'), art = path.join(dir, 'art.jpg');
    fs.writeFileSync(file, 'episode');
    fs.writeFileSync(art, 'picture');
    const rec = { id: 'e1', kind: 'podcast', file: path.basename(file), title: 'One', subdir: 'Tape Hiss', size: 7, art: '0123456789abcdef.jpg' };
    media.e1 = { file, rec, art };
    media.s1.rec.art = rec.art;
    media.s1.art = art;
    await ph.request(w.port, 'POST', '/v1/inventory', { files: [], books: true });
    assert.throws(() => w.queue(phoneId, ['e1']), /Update Metro Player on P to sync podcasts/);
    await ph.request(w.port, 'POST', '/v1/inventory', { files: [], books: true, podcasts: true });
    assert.equal((await raw(w.port, '/v1/cover/e1', ph.identity)).status, 404, 'not queued, so not served');
    w.queue(phoneId, ['e1', 's1', 's2']);
    const r = await ph.request(w.port, 'GET', '/v1/queue');
    assert.deepEqual(r.body.items.map((i) => [i.id, i.kind, i.path, i.cover]), [
        ['e1', 'podcast', 'Podcasts/Tape Hiss/2026-12-15 One.mp3', rec.art],
        ['s1', 'song', 'Music/AC_DC/Live_ 1992/one.mp3', undefined], ['s2', 'song', r.body.items[2].path, undefined],
    ]);
    const f = await raw(w.port, '/v1/cover/e1', ph.identity);
    assert.deepEqual([f.status, f.headers['content-type'], f.body.toString()], [200, 'image/jpeg', 'picture']);
    assert.equal((await raw(w.port, '/v1/file/e1', ph.identity)).body.toString(), 'episode');
    assert.equal((await raw(w.port, '/v1/cover/s2', ph.identity)).status, 404, 'has none');
    assert.equal((await raw(w.port, '/v1/cover/e1', makeSelfSigned())).status, 401);
    const files = [{ kind: 'podcast', path: 'Podcasts/Tape Hiss/2026-12-15 One.mp3', size: 7, key: 'k1' }];
    assert.deepEqual(matchFiles([rec], files), ['e1']);
    await ph.request(w.port, 'POST', '/v1/inventory', { files, podcasts: true, total: 100, free: 50 });
    assert.equal(w.info().phones[0].space.podcastBytes, 7);
});

test('a playlist dropped on a phone waits after its songs, and the phone says when it wrote it', async (t) => {
    const { w, ph, phoneId } = await pairedWithMedia(t);
    let r = w.queue(phoneId, ['s1'], [{ id: 'pl1', name: 'Mix', ids: ['s2', 'v1', 's1', 'gone'] }]);
    assert.equal(r.lists, 1);
    assert.equal(w.info().phones[0].queued, 2, 'the badge counts the playlist');
    w.queue(phoneId, [], [{ id: 'pl1', name: 'Mix!', ids: ['s1'] }]);
    r = await ph.request(w.port, 'GET', '/v1/queue');
    assert.deepEqual(r.body.playlists, [{
        id: 'pl1', name: 'Mix!',
        songs: [{ path: 'Music/AC_DC/Live_ 1992/one.mp3', title: 'one.mp3', artist: 'AC/DC', album: 'Live: 1992', duration: null }],
    }], 'queued again replaces the waiting copy; videos and missing songs are left out');
    r = await ph.request(w.port, 'POST', '/v1/done', { id: 's1', result: 'copied' });
    assert.deepEqual(r.body, { ok: true, left: 1 }, 'not done while the playlist waits');
    r = await ph.request(w.port, 'POST', '/v1/done', { playlist: 'pl1', result: 'copied' });
    assert.deepEqual(r.body, { ok: true, left: 0 });
    assert.deepEqual(w.info().phones[0].playlists, [{ id: 'pl1', name: 'Mix!' }]);

    r = await ph.request(w.port, 'POST', '/v1/inventory', { files: [], playlists: [{ id: 'pl1', name: 'Mix!' }], total: 10, free: 5 });
    assert.deepEqual(w.playlistSongs(phoneId), [{ id: 'pl1', name: 'Mix!', ids: ['s1'] }], 'its songs are kept: the phone lists names only');

    // The phone's own list of playlists replaces what the computer thought was there.
    r = await ph.request(w.port, 'POST', '/v1/inventory', { files: [], playlists: [{ id: 'pl9', name: 'Other' }, { name: 'Made elsewhere' }], total: 10, free: 5 });
    assert.equal(r.status, 200);
    assert.deepEqual(w.info().phones[0].playlists, [{ id: 'pl9', name: 'Other' }, { id: null, name: 'Made elsewhere' }]);
    assert.deepEqual(w.playlistSongs(phoneId).map((p) => p.ids), [null, null]);
});

test('the event stream lights the icon and says when songs are queued', async (t) => {
    const { w, ph, phoneId } = await pairedWithMedia(t);
    const changes = [];
    w.on('changed', () => changes.push(w.info().phones[0].connected));
    const events = [];
    const req = https.request({ host: '127.0.0.1', port: w.port, path: '/v1/events', key: ph.identity.key, cert: ph.identity.cert, rejectUnauthorized: false, agent: false });
    const opened = new Promise((resolve) => req.on('response', (res) => {
        res.setEncoding('utf8');
        res.on('data', (c) => { events.push(c); resolve(); });
    }));
    req.end();
    await opened;
    assert.equal(w.isConnected(phoneId), true);
    assert.equal(w.queue(phoneId, ['s2']).connected, true);
    await new Promise((r) => setTimeout(r, 100));
    assert.match(events.join(''), /event: queue\ndata: \{"queued":0\}[\s\S]*event: queue\ndata: \{"queued":1\}/);
    req.destroy();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(w.isConnected(phoneId), false, 'closing Metro Player on the phone turns the icon off');
    assert.ok(changes.includes(true) && changes.at(-1) === false);
});

test('forgetting a phone drops its queue and closes its stream', async (t) => {
    const { w, phoneId } = await pairedWithMedia(t);
    w.queue(phoneId, ['s1']);
    w.forget(phoneId);
    assert.deepEqual(w.syncedMap(), {});
    assert.throws(() => w.queue(phoneId, ['s1']), /isn’t paired/);
});

test('a phone that connects is asked what it has, and its list becomes what’s synced', async (t) => {
    const { matchFiles } = require('../src/main/devices');
    const records = [
        { id: 's1', kind: 'track', file: 'one.mp3', size: 1000, title: 'One', artist: 'AC/DC', albumArtist: 'AC/DC', album: 'Live', duration: 200 },
        { id: 's2', kind: 'track', file: 'two.flac', size: 50, title: 'Two', artist: 'AC/DC', albumArtist: 'AC/DC', album: 'Live', duration: 180 },
        { id: 's3', kind: 'track', file: 'three.mp3', size: 70, title: 'Three', artist: 'AC/DC', albumArtist: 'AC/DC', album: 'Live', duration: 90 },
    ];
    const { w } = await desktop(t, { match: (files) => matchFiles(records, files) });
    const ph = phone();
    const session = w.openPairing();
    await ph.request(w.port, 'POST', '/v1/pair', { v: 2, name: 'P', proof: await proofOf(session.code, 'phone', w.loadIdentity().fp, ph.fp) });
    const phoneId = w.info().phones[0].id;

    const events = [];
    const req = https.request({ host: '127.0.0.1', port: w.port, path: '/v1/events', key: ph.identity.key, cert: ph.identity.cert, rejectUnauthorized: false, agent: false });
    const opened = new Promise((resolve) => req.on('response', (res) => {
        res.setEncoding('utf8');
        res.on('data', (c) => { events.push(c); resolve(); });
    }));
    req.end();
    await opened;
    await new Promise((r) => setTimeout(r, 50));
    assert.match(events.join(''), /event: inventory/, 'asked on connect');
    assert.equal(w.info().phones[0].scanning, true);

    const r = await ph.request(w.port, 'POST', '/v1/inventory', {
        total: 1000000, free: 400000,
        screen: { w: 1080, h: 2400, mm: 63.6, corner: 70, cutout: { x: 508, y: 38, w: 64, h: 64 }, extra: '<b>' },
        files: [
            { kind: 'song', path: 'Music/Metro Player/AC_DC/Live/one.mp3', size: 1000 }, // by name and size
            { kind: 'song', path: 'Music/Other/03 Two.m4a', size: 33, title: 'Two', artist: 'AC/DC', album: 'Live', duration: 181 }, // by tags
            { kind: 'song', path: 'Music/x.mp3', size: 5, title: 'Unknown' },
        ],
    });
    assert.deepEqual(r.body, { ok: true, files: 3, matched: 2 });
    const info = w.info().phones[0];
    assert.equal(info.scanning, false);
    assert.equal(info.files, 3);
    assert.deepEqual(info.screen, { w: 1080, h: 2400, mm: 63.6, corner: 70, cutout: { x: 508, y: 38, w: 64, h: 64 } });
    assert.deepEqual(info.space, { total: 1000000, free: 400000, musicBytes: 1038, videoBytes: 0, pictureBytes: 0, bookBytes: 0, podcastBytes: 0 });
    assert.deepEqual(w.syncedMap()[`wifi:${phoneId}`].sort(), ['s1', 's2']);
    await ph.request(w.port, 'POST', '/v1/inventory', { files: [], screen: { w: '1', h: 5 } });
    assert.equal(w.info().phones[0].screen.w, 1080, 'a bad screen keeps the last good one');

    assert.equal(w.requestInventory(phoneId), true, 'rescan asks again');
    req.destroy();
    await new Promise((r2) => setTimeout(r2, 100));
    assert.equal(w.info().phones[0].scanning, false, 'gone, so not checking');
    assert.equal(w.requestInventory(phoneId), false);
});

test('a phone that pairs again with a new key takes over its old pairing', async (t) => {
    const { w } = await desktop(t);
    const pairAs = async (ph, body) => {
        const s = w.openPairing();
        return ph.request(w.port, 'POST', '/v1/pair', { v: 2, ...body, proof: await proofOf(s.code, 'phone', w.loadIdentity().fp, ph.fp) });
    };
    const first = phone();
    await pairAs(first, { name: 'Pixel 7a', device: 'a1b2c3d4e5f60718' });
    const id = w.info().phones[0].id;
    const again = phone(); // reinstalled: new key, same device id
    const r = await pairAs(again, { name: 'Pixel 7a', device: 'a1b2c3d4e5f60718' });
    assert.equal(r.body.deviceId, id);
    assert.equal(w.info().phones.length, 1);
    assert.equal((await first.request(w.port, 'GET', '/v1/ping')).status, 401, 'the old key no longer works');
    assert.equal((await again.request(w.port, 'GET', '/v1/ping')).status, 200);

    await pairAs(phone(), { name: 'Pixel 7a', device: 'ffffffffffffffff' });
    assert.equal(w.info().phones.length, 2, 'another phone with the same name is another phone');
});

test('pairings from before phones sent an id are folded together by name', () => {
    const { mergeRepairs } = require('../src/main/wireless');
    const phones = [
        { id: 'old', fp: 'aa', name: 'Pixel 7a', pairedAt: 1, lastSeen: 5, queue: ['q1'], synced: ['s1'] },
        { id: 'new', fp: 'bb', name: 'Pixel 7a', pairedAt: 9, lastSeen: 9, queue: [], synced: ['s2'] },
        { id: 'other', fp: 'cc', name: 'Galaxy', pairedAt: 3, queue: [], synced: [] },
    ];
    assert.equal(mergeRepairs(phones), true);
    assert.deepEqual(phones.map((p) => [p.id, p.fp]), [['old', 'bb'], ['other', 'cc']]);
    assert.deepEqual(phones[0].synced, ['s1', 's2']);
    assert.equal(mergeRepairs(phones), false);
});
