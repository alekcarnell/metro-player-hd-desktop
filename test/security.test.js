'use strict';
// What hostile feeds, pictures and network neighbours mustn't be able to do.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isPrivateAddress, isLocalPeer, isPrivateHost } = require('../src/main/netguard');
const { Podcasts, parseFeed } = require('../src/main/podcasts');
const { pixelCount } = require('../src/main/library');

const feed = (title, more = '') => `<rss><channel><title>${title}</title>${more}</channel></rss>`;

test('private addresses are told from public ones, however they are written', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
        '::1', '[::1]', '::', 'fe80::1%eth0', 'fd12::1', '::ffff:192.168.1.1', '::ffff:c0a8:101']) assert.ok(isPrivateAddress(a), a);
    for (const a of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:8.8.8.8', '::ffff:808:808', '', 'example.com', null]) assert.ok(!isPrivateAddress(a), String(a));
});

test('wireless sync answers this computer’s own networks only', () => {
    const ifaces = { wlan0: [{ cidr: '192.168.1.20/24' }, { cidr: '2001:db8:1:2::20/64' }] };
    for (const a of ['127.0.0.1', '::ffff:192.168.1.50', '2001:db8:1:2::50']) assert.ok(isLocalPeer(a, ifaces), a);
    for (const a of ['203.0.113.9', '::ffff:203.0.113.9', '2001:db8:1:3::50', undefined]) assert.ok(!isLocalPeer(a, ifaces), String(a));
});

test('host names are judged by where they lead', async () => {
    const dns = { 'router.example': ['192.168.1.1'], 'both.example': ['93.184.216.34', '::1'], 'site.example': ['93.184.216.34'] };
    const resolve = async (h) => { if (!dns[h]) throw new Error('not found'); return dns[h]; };
    for (const h of ['router.example', 'both.example', 'localhost', 'x.localhost', 'LOCALHOST.', '[::1]', new URL('http://2130706433/').hostname]) assert.equal(await isPrivateHost(h, resolve), true, h);
    for (const h of ['site.example', 'nowhere.example', '93.184.216.34']) assert.equal(await isPrivateHost(h, resolve), false, h);
});

test('a feed full of "<" is read in a moment', () => {
    const started = Date.now();
    const f = parseFeed(feed(`<![CDATA[${'<'.repeat(5e6)}]]>`));
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
    assert.ok(f.title.length <= 500);
});

/** Podcasts with a pretend internet: replies is { address: () => Response }. */
function podcasts(t, replies) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-pod-'));
    const asked = [], art = [];
    const p = new Podcasts({
        file: path.join(dir, 'podcasts.json'),
        fetch: async (url, _opts, from) => { asked.push([url, from]); return replies[url](); },
        saveArt: async (buf) => { art.push(buf); return buf ? 'saved' : null; },
    });
    t.after(() => { clearTimeout(p.store.timer); fs.rmSync(dir, { recursive: true, force: true }); });
    return { p, asked, art };
}

/** A reply that never ends and doesn't say so. read.bytes: how much of it was taken. */
function endless(read) {
    const chunk = new Uint8Array(1024 * 1024).fill(97);
    return new Response(new ReadableStream({ pull(c) { read.bytes += chunk.length; c.enqueue(chunk); } }));
}

test('an endless feed or picture is dropped at the limit', async (t) => {
    const read = { bytes: 0 };
    const { p, art } = podcasts(t, {
        'https://a.example/feed': () => endless(read),
        'https://b.example/feed': () => new Response(feed('B', '<image><url>https://b.example/art</url></image>')),
        'https://b.example/art': () => endless(read),
    });
    await assert.rejects(p.subscribe('https://a.example/feed'), /too large/);
    assert.ok(read.bytes < 20 * 1024 * 1024);
    read.bytes = 0;
    const f = await p.subscribe('https://b.example/feed');
    assert.equal(f.art, null);
    assert.deepEqual(art, [null]);
    assert.ok(read.bytes < 12 * 1024 * 1024);
});

test('a feed’s picture is fetched on the feed’s behalf', async (t) => {
    const { p, asked } = podcasts(t, {
        'https://a.example/feed': () => new Response(feed('A', '<image><url>http://192.168.1.1/reboot</url></image>')),
        'http://192.168.1.1/reboot': () => { throw new Error('refused'); },
    });
    await p.subscribe('https://a.example/feed');
    assert.deepEqual(asked, [['https://a.example/feed', 'https://a.example/feed'], ['http://192.168.1.1/reboot', 'https://a.example/feed']]);
});

test('a picture’s size is read from its header', () => {
    const png = Buffer.alloc(40);
    png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(50000, 16); png.writeUInt32BE(40000, 20);
    assert.equal(pixelCount(png), 2e9);
    // A JPEG with an APP0 block, a Huffman table (C4, not a frame) and then a progressive frame.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc4, 0, 4, 9, 9, 0xff, 0xff, 0xc2, 0, 11, 8, 0x10, 0, 0x20, 0, 1, 1, 0x11, 0]);
    assert.equal(pixelCount(jpeg), 0x1000 * 0x2000);
    for (const junk of [Buffer.alloc(0), Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]), Buffer.alloc(100)]) assert.equal(pixelCount(junk), 0);
});
