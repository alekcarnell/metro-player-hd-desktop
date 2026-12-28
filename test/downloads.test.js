'use strict';
// Podcast episodes saved as files, and those files on a device.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Podcasts } = require('../src/main/podcasts');
const { Downloads, episodeFile, episodeExt, seriesDir } = require('../src/main/downloads');
const { Library } = require('../src/main/library');
const { Devices, matchFiles, destRel } = require('../src/main/devices');
const { idFor } = require('../src/main/paths');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const item = (n, url, more = '') => `<item><title>Show: part ${n}</title><guid>g${n}</guid><pubDate>Tue, 15 Dec 2026 12:00:00 GMT</pubDate><enclosure url="${url}" type="audio/mpeg"/>${more}</item>`;
const FEED = 'https://a.example/feed';
const audio = (body = 'x'.repeat(500), headers = {}) => new Response(body, { headers: { 'content-type': 'audio/mpeg', 'content-length': String(Buffer.byteLength(body)), ...headers } });

/** A library with a podcasts folder, and a subscription to a pretend feed. replies: { address: (signal) => Response }. */
async function setup(t, replies, items = [1, 2, 3].map((n) => item(n, `https://a.example/${n}.mp3`)), opts = {}) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-dl-'));
    const root = path.join(tmp, 'Podcasts');
    fs.mkdirSync(root);
    const libs = { separate: false, music: [], videos: [], pictures: [], podcasts: [root], audiobooks: [] };
    const library = new Library({ dataDir: path.join(tmp, 'data'), getLibraries: () => libs });
    const asked = [];
    let feed = items;
    const all = {
        [FEED]: () => new Response(`<rss><channel><title>Tape/Hiss</title><image><url>https://a.example/art.jpg</url></image>${feed.join('')}</channel></rss>`),
        'https://a.example/art.jpg': () => new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } }),
        ...replies,
    };
    const fetch = async (url, { signal } = {}, from) => { asked.push([url, from]); return all[url](signal); };
    const podcasts = new Podcasts({
        file: path.join(tmp, 'podcasts.json'), fetch, saveArt: (b, type) => library.saveArt(b, type),
        artPath: (n) => library.artPath(n), idOf: (p) => (library.recordFor(idFor(p)) ? idFor(p) : null),
    });
    const downloads = new Downloads({ podcasts, library, fetch, folder: async () => root, ...opts });
    t.after(() => { downloads.stop(); podcasts.store.flush(); library.flush(); fs.rmSync(tmp, { recursive: true, force: true }); });
    const f = await podcasts.subscribe(FEED);
    const ep = (n) => idFor(`g${n}`);
    const files = () => fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(root, path.join(e.parentPath, e.name))).sort();
    return { tmp, root, library, podcasts, downloads, feed: f, ep, files, asked, setFeed: (list) => { feed = list; } };
}

test('an episode is saved with its podcast’s picture, joins the collection, and plays from the file', async (t) => {
    const { root, library, podcasts, downloads, feed, ep, files, asked } = await setup(t, { 'https://a.example/1.mp3': () => audio() });
    const seen = [];
    downloads.on('progress', (p) => seen.push(p));
    const running = downloads.start(feed.id, ep(1));
    assert.equal(downloads.start(feed.id, ep(1)), running, 'asked for twice, downloaded once');
    assert.deepEqual(downloads.state(), [{ feed: feed.id, id: ep(1), done: 0, total: null }]);
    const id = await running;
    assert.deepEqual(downloads.state(), []);
    assert.deepEqual(files(), ['Tape_Hiss/2026-12-15 Show_ part 1.mp3', 'Tape_Hiss/cover.jpg']);
    const file = path.join(root, 'Tape_Hiss/2026-12-15 Show_ part 1.mp3');
    assert.equal(id, idFor(file));
    assert.ok(library.recordFor(id).art, 'has the podcast’s picture');
    assert.deepEqual(podcasts.list()[0].episodes.map((e) => e.file), [id, undefined, undefined]);
    assert.ok(!JSON.stringify(podcasts.list()).includes(root), 'the window never sees the path');
    assert.equal(podcasts.savedPath(feed.id, ep(1)), file);
    assert.deepEqual(asked.at(-1), ['https://a.example/1.mp3', FEED], 'fetched on the feed’s behalf');
    assert.ok(seen.length >= 1);
    const n = asked.length;
    assert.equal(await downloads.start(feed.id, ep(1)), id);
    assert.equal(asked.length, n, 'already there: not fetched again');

    await downloads.remove(feed.id, ep(1));
    assert.deepEqual(fs.readdirSync(root), [], 'nor is its folder left behind');
    assert.equal(library.recordFor(id), null);
    assert.equal(podcasts.list()[0].episodes[0].file, undefined);
});

test('a downloaded episode stays when the feed drops it, and a file deleted elsewhere is let go', async (t) => {
    const { root, library, podcasts, downloads, feed, ep, setFeed } = await setup(t, { 'https://a.example/1.mp3': () => audio(), 'https://a.example/2.mp3': () => audio() });
    const id = await downloads.start(feed.id, ep(1));
    podcasts.setPlayed(ep(1), true);
    setFeed([item(4, 'https://a.example/4.mp3')]);
    await podcasts.refresh(feed.id);
    assert.deepEqual(podcasts.list()[0].episodes.map((e) => [e.id, e.played, e.file]), [[ep(4), false, undefined], [ep(1), true, id]]);
    fs.unlinkSync(path.join(root, 'Tape_Hiss/2026-12-15 Show_ part 1.mp3'));
    await library.scan();
    assert.equal(podcasts.savedId(feed.id, ep(1)), null);
    await podcasts.refresh(feed.id);
    assert.deepEqual(podcasts.list()[0].episodes.map((e) => e.id), [ep(4)]);
});

test('an episode added while a scan runs isn’t dropped when the scan ends', async (t) => {
    const { root, library } = await setup(t, {});
    const file = path.join(root, 'New.mp3');
    library.hold(); // the scan waits before its first look
    const scan = library.scan();
    const walked = library.store.data.items;
    fs.writeFileSync(file, 'x');
    await library.add(file);
    fs.renameSync(file, `${file}.away`); // as if the scan had listed the folder before it came
    library.release();
    await scan;
    assert.ok(walked[file]);
});

test('what isn’t an audio file, or never ends, is refused and leaves nothing behind', async (t) => {
    const endless = () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); } }), { headers: { 'content-type': 'audio/mpeg' } });
    const { downloads, feed, ep, files } = await setup(t, {
        'https://a.example/1.mp3': () => new Response('<html>Sign in</html>', { headers: { 'content-type': 'text/html' } }),
        'https://a.example/2.mp3': () => audio('<!DOCTYPE html><p>Sign in'),
        'https://a.example/3.mp3': endless,
        'https://a.example/4.mp3': () => audio('x', { 'content-length': '99999999999' }),
        'https://a.example/5.mp3': () => audio('short', { 'content-length': '500' }),
        'https://a.example/6.mp3': () => new Response('gone', { status: 404 }),
        'https://a.example/7.mp3': () => { throw new Error('net::ERR_FAILED at secret'); },
    }, [1, 2, 3, 4, 5, 6, 7].map((n) => item(n, `https://a.example/${n}.mp3`)).concat('<item><title>V</title><guid>g8</guid><enclosure url="https://a.example/8.mp4" type="video/mp4"/></item>'), { maxBytes: 8 * 1024 * 1024 });
    const fails = (n, re) => assert.rejects(downloads.start(feed.id, ep(n)), re, `episode ${n}`);
    await fails(1, /didn’t send an audio file/);
    await fails(2, /didn’t send an audio file/);
    await fails(3, /too large/);
    await fails(4, /too large/);
    await fails(5, /cut short/);
    await fails(6, /HTTP 404/);
    await fails(7, /^Error: The episode didn’t download\. Check your internet/);
    await fails(8, /Video episodes/);
    await fails(9, /isn’t in the podcast/);
    assert.deepEqual(files(), []);
    assert.deepEqual(downloads.state(), []);
});

test('two download at once, the rest wait; one can be stopped, and a silent one gives up', async (t) => {
    const open = {};
    const slow = (n) => () => new Response(new ReadableStream({ start(c) { open[n] = c; c.enqueue(new Uint8Array(10)); } }), { headers: { 'content-type': 'audio/mpeg' } });
    const { downloads, feed, ep, files } = await setup(t, Object.fromEntries([1, 2, 3, 4].map((n) => [`https://a.example/${n}.mp3`, slow(n)])),
        [1, 2, 3, 4].map((n) => item(n, `https://a.example/${n}.mp3`)), { stallMs: 400 });
    const until = async (ok) => { for (let i = 0; !ok() && i < 200; i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok()); };
    const [one, two, three, four] = [1, 2, 3, 4].map((n) => { const p = downloads.start(feed.id, ep(n)); p.catch(() => {}); return p; });
    await until(() => open[1] && open[2]);
    assert.equal(open[3], undefined);
    downloads.cancel(feed.id, ep(3)); // while it waits
    await assert.rejects(three, (e) => e.canceled);
    downloads.cancel(feed.id, ep(1)); // while it runs
    await assert.rejects(one, (e) => e.canceled);
    await until(() => open[4]);
    open[2].close();
    await two;
    await assert.rejects(four, /stopped responding/);
    assert.deepEqual(files(), ['Tape_Hiss/2026-12-15 Show_ part 2.mp3', 'Tape_Hiss/cover.jpg']);
});

test('names are safe, short enough and never hidden', () => {
    const date = new Date(2026, 11, 5, 12).getTime();
    assert.equal(episodeFile({ title: '../../etc/passwd', date }, '.mp3'), '2026-12-05 .._.._etc_passwd.mp3');
    assert.equal(episodeFile({ title: '../../.bashrc', date: null }, '.mp3'), '_.._.bashrc.mp3');
    assert.equal(episodeFile({ title: '...', date: null }, '.mp3'), 'Episode.mp3');
    assert.equal(seriesDir({ title: '..' }), 'Podcast');
    assert.equal(seriesDir({ title: '.config' }), 'config');
    for (const c of ['x', '語', '😀']) {
        const n = episodeFile({ title: c.repeat(400), date }, '.mp3');
        assert.ok(n.length <= 120 && Buffer.byteLength(n) <= 200 && n.endsWith('.mp3') && n.isWellFormed(), c);
    }
    assert.equal(episodeExt('https://a.example/x.M4A?token=1', 'audio/mpeg'), '.m4a');
    assert.equal(episodeExt('https://a.example/play.php', 'audio/x-m4a'), '.m4a');
    assert.equal(episodeExt('https://a.example/run.exe', 'application/octet-stream', ''), '.mp3');
});

test('two episodes with the same name on the same day keep a file each', async (t) => {
    const same = [1, 2].map((n) => `<item><title>News</title><guid>g${n}</guid><enclosure url="https://a.example/${n}.mp3" type="audio/mpeg"/></item>`);
    const { downloads, feed, ep, files } = await setup(t, { 'https://a.example/1.mp3': () => audio('one'), 'https://a.example/2.mp3': () => audio('two') }, same);
    const ids = await Promise.all([downloads.start(feed.id, ep(1)), downloads.start(feed.id, ep(2))]);
    assert.notEqual(ids[0], ids[1]);
    assert.equal(files().length, 3);
});

test('episodes sync into the device’s Podcasts folder with their cover, and are deleted from it', async (t) => {
    const { tmp, library, downloads, feed, ep } = await setup(t, { 'https://a.example/1.mp3': () => audio('one'), 'https://a.example/2.mp3': () => audio('three') });
    const ids = [await downloads.start(feed.id, ep(1)), await downloads.start(feed.id, ep(2))];
    // A player, the top of a phone's storage, and a phone's Music folder.
    for (const [name, sub, phone] of [['player', '', false], ['phone1', '', true], ['phone2', 'Music', true]]) {
        const top = path.join(tmp, name), dir = path.join(top, sub);
        fs.mkdirSync(dir, { recursive: true });
        if (phone) fs.mkdirSync(path.join(top, 'Android'));
        const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => null });
        devices.set('phone', dir);
        await devices.scan('phone');
        const r = await devices.sync('phone', ids);
        assert.deepEqual([r.copied, r.failed], [2, 0], name);
        const show = path.join(top, 'Podcasts', 'Tape_Hiss');
        assert.deepEqual(fs.readdirSync(show).sort(), ['2026-12-15 Show_ part 1.mp3', '2026-12-15 Show_ part 2.mp3', 'folder.jpg']);
        assert.ok(fs.readFileSync(path.join(show, 'folder.jpg')).equals(JPEG));
        assert.equal((await devices.sync('phone', ids)).skipped, 2);
        const info = await devices.info('phone');
        assert.deepEqual([info.podcastBytes, info.musicBytes], [8, 0]);
        for (const full of [false, true]) {
            await devices.scan('phone', () => {}, { full });
            assert.deepEqual(devices.syncedMap().phone.sort(), ids.slice().sort(), 'still known after a check');
        }
        assert.deepEqual((await devices.remove('phone', [ids[0]])).deleted, [ids[0]]);
        assert.ok(fs.existsSync(path.join(show, 'folder.jpg')), 'the cover stays while an episode does');
        assert.deepEqual((await devices.remove('phone', [ids[1]])).deleted, [ids[1]]);
        assert.ok(!fs.existsSync(show));
    }
    const recs = ids.map((id) => library.forSync(library.pathFor(id), library.recordFor(id)));
    assert.deepEqual(matchFiles(recs, [{ kind: 'podcast', path: destRel('', recs[0], library.pathFor(ids[0])), size: 3 }]), [ids[0]]);
});

test('an audiobook’s cover goes with it, is replaced when it changes, and one of the user’s own is left alone', async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-bookcover-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const shelf = path.join(tmp, 'Audiobooks');
    const put = (rel, data) => { const f = path.join(shelf, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
    put('Dune/CD 1/01.mp3', 'a'); put('Dune/CD 2/01.mp3', 'bb'); put('Dune/cover.jpg', JPEG);
    put('Emma/01.mp3', 'ccc'); put('Emma/cover.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
    put('Bare/01.mp3', 'dddd');
    put('Loose.mp3', 'eeeee'); put('Loose.jpg', JPEG);
    const library = new Library({ dataDir: path.join(tmp, 'data'), getLibraries: () => ({ music: [], videos: [], pictures: [], podcasts: [], audiobooks: [shelf] }) });
    await library.scan();
    while (library.artChecking) await new Promise((r) => setTimeout(r, 5));
    const ids = [...library.byId.keys()], id = (rel) => idFor(path.join(shelf, rel));
    const top = path.join(tmp, 'player'), home = path.join(top, 'Audiobooks');
    fs.mkdirSync(path.join(home, 'Emma'), { recursive: true });
    fs.writeFileSync(path.join(home, 'Emma', 'Cover.JPG'), 'mine');
    const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => null });
    devices.set('device', top);
    await devices.scan('device');
    assert.equal((await devices.sync('device', ids)).copied, 5);
    const files = () => fs.readdirSync(home, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(home, path.join(e.parentPath, e.name))).sort();
    assert.deepEqual(files(), ['Bare/01.mp3', 'Dune/CD 1/01.mp3', 'Dune/CD 1/folder.jpg', 'Dune/CD 2/01.mp3', 'Dune/CD 2/folder.jpg', 'Emma/01.mp3', 'Emma/Cover.JPG', 'Loose.mp3']);

    // A book synced before it had a cover gets it when it's synced again.
    library.recordFor(id('Bare/01.mp3')).art = await library.saveArt(Buffer.from([0x89, 0x50, 0x4e, 0x47, 2]), 'image/png');
    library.recordFor(id('Dune/CD 1/01.mp3')).art = library.recordFor(id('Bare/01.mp3')).art;
    const again = await devices.sync('device', ids);
    assert.deepEqual([again.copied, again.skipped], [0, 5]);
    assert.ok(files().includes('Bare/folder.png'));
    assert.deepEqual(fs.readdirSync(path.join(home, 'Dune/CD 1')).sort(), ['01.mp3', 'folder.png']);
    await devices.remove('device', ids);
    assert.deepEqual(files(), ['Emma/Cover.JPG']);
    library.flush();
});
