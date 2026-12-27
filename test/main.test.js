'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { safeJoin, safeName, parseRange, mediaKind, idFor } = require('../src/main/paths');
const { titleFromFile, trackNoFromFile, folderTags, folderLabel, trackRecord, trimToImage } = require('../src/main/library');
const { parseFeed, parseDuration } = require('../src/main/podcasts');
const { destFor } = require('../src/main/devices');

test('safeJoin keeps paths inside the root', () => {
    const root = path.resolve('/srv/app');
    assert.equal(safeJoin(root, 'js/app.js'), path.join(root, 'js/app.js'));
    assert.equal(safeJoin(root, '../etc/passwd'), path.join(root, 'etc/passwd'));
    assert.equal(safeJoin(root, '/../../etc/passwd'), path.join(root, 'etc/passwd'));
    assert.equal(safeJoin(root, ''), root);
});

test('safeName makes FAT-safe names', () => {
    assert.equal(safeName('AC/DC: Live?'), 'AC_DC_ Live_');
    assert.equal(safeName('Trailing dots...'), 'Trailing dots');
    assert.equal(safeName('   '), 'Unknown');
    assert.equal(safeName('x'.repeat(300)).length, 120);
});

test('parseRange handles open, closed, suffix and invalid ranges', () => {
    assert.deepEqual(parseRange('bytes=0-', 1000), { start: 0, end: 999 });
    assert.deepEqual(parseRange('bytes=100-199', 1000), { start: 100, end: 199 });
    assert.deepEqual(parseRange('bytes=900-5000', 1000), { start: 900, end: 999 });
    assert.deepEqual(parseRange('bytes=-100', 1000), { start: 900, end: 999 });
    assert.equal(parseRange('bytes=1000-', 1000), null);
    assert.equal(parseRange('bytes=5-2', 1000), null);
    assert.equal(parseRange('items=0-1', 1000), null);
});

test('mediaKind sorts files by extension', () => {
    assert.equal(mediaKind('/a/b.MP3'), 'audio');
    assert.equal(mediaKind('/a/b.flac'), 'audio');
    assert.equal(mediaKind('/a/b.mp4'), 'video');
    assert.equal(mediaKind('/a/b.jpeg'), 'image');
    assert.equal(mediaKind('/a/b.txt'), null);
});

test('titles and track numbers come from file names', () => {
    assert.equal(titleFromFile('/m/03 - Night Bus Home.mp3'), 'Night Bus Home');
    assert.equal(titleFromFile('/m/1-07 Signal_Bloom.flac'), 'Signal Bloom');
    assert.equal(titleFromFile('/m/Undertow.ogg'), 'Undertow');
    assert.equal(titleFromFile('/m/1979.mp3'), '1979');
    assert.equal(trackNoFromFile('/m/03 - Night Bus Home.mp3'), 3);
    assert.equal(trackNoFromFile('/m/1-07 Signal Bloom.flac'), 7);
    assert.equal(trackNoFromFile('/m/Undertow.ogg'), null);
});

test('artist and album fall back to the folder layout', () => {
    const root = path.resolve('/music');
    assert.deepEqual(folderTags(path.join(root, 'Juniper Vale', 'Cedar & Smoke', '01 Pinewood.mp3'), root), { artist: 'Juniper Vale', album: 'Cedar & Smoke' });
    assert.deepEqual(folderTags(path.join(root, 'Loose', 'song.mp3'), root), { artist: null, album: 'Loose' });
    assert.deepEqual(folderTags(path.join(root, 'song.mp3'), root), { artist: null, album: null });
    assert.equal(folderLabel(path.join(root, 'Camera', '2026', 'a.jpg'), root), 'Camera / 2026');
    assert.equal(folderLabel(path.join(root, 'a.jpg'), root), 'music');
});

test('trackRecord prefers tags and fills gaps', () => {
    const root = path.resolve('/music');
    const file = path.join(root, 'Folder Artist', 'Folder Album', '02 Fallback Title.mp3');
    const stat = { mtimeMs: 1, size: 2 };
    const tagged = trackRecord({ file, root, stat, added: 5, common: { title: 'Real', artist: 'Tag Artist', album: 'Tag Album', year: 2010, track: { no: 4 }, genre: ['Indie'] }, format: { duration: 201.6 } });
    assert.equal(tagged.title, 'Real');
    assert.equal(tagged.artist, 'Tag Artist');
    assert.equal(tagged.albumArtist, 'Tag Artist');
    assert.equal(tagged.trackNo, 4);
    assert.equal(tagged.duration, 202);
    assert.equal(tagged.genre, 'Indie');
    const bare = trackRecord({ file, root, stat, added: 5 });
    assert.equal(bare.title, 'Fallback Title');
    assert.equal(bare.artist, 'Folder Artist');
    assert.equal(bare.album, 'Folder Album');
    assert.equal(bare.trackNo, 2);
    assert.equal(bare.id, idFor(file));
});

test('trackRecord reads music-metadata 13 field names', () => {
    const root = path.resolve('/music');
    const file = path.join(root, 'A', 'B', '09 x.mp3');
    const r = trackRecord({ file, root, stat: { mtimeMs: 1, size: 2 }, added: 1, common: { title: 'T', artist: 'Guest', albumArtist: 'Band', trackNumber: 3, discNumber: 2, genres: ['Folk'] } });
    assert.equal(r.albumArtist, 'Band');
    assert.equal(r.artist, 'Guest');
    assert.equal(r.trackNo, 3);
    assert.equal(r.discNo, 2);
    assert.equal(r.genre, 'Folk');
});

test('parseDuration reads itunes:duration formats', () => {
    assert.equal(parseDuration('3600'), 3600);
    assert.equal(parseDuration('61:05'), 3665);
    assert.equal(parseDuration('1:01:05'), 3665);
    assert.equal(parseDuration(''), null);
    assert.equal(parseDuration('soon'), null);
});

test('parseFeed reads an RSS podcast feed', () => {
    const xml = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
      <title>Tape Hiss</title><itunes:author>Rewind Radio</itunes:author>
      <description><![CDATA[<p>The history of <b>recorded</b> music &amp; more.</p>]]></description>
      <itunes:image href="https://example.com/art.jpg"/>
      <item><title>Minidisc Forever</title><guid>ep-2</guid><pubDate>Tue, 15 Dec 2026 10:00:00 GMT</pubDate>
        <itunes:duration>41:20</itunes:duration><enclosure url="https://example.com/2.mp3" type="audio/mpeg" length="1"/></item>
      <item><title>No audio</title><guid>ep-x</guid></item>
      <item><title>Wax Cylinders</title><enclosure url="javascript:alert(1)" type="audio/mpeg"/></item>
    </channel></rss>`;
    const f = parseFeed(xml);
    assert.equal(f.title, 'Tape Hiss');
    assert.equal(f.author, 'Rewind Radio');
    assert.equal(f.description, 'The history of recorded music & more.');
    assert.equal(f.image, 'https://example.com/art.jpg');
    assert.equal(f.episodes.length, 1);
    assert.equal(f.episodes[0].title, 'Minidisc Forever');
    assert.equal(f.episodes[0].duration, 2480);
    assert.equal(f.episodes[0].id, idFor('ep-2'));
    assert.ok(f.episodes[0].date > 0);
});

test('parseFeed rejects a page that is not a feed', () => {
    assert.throws(() => parseFeed('<html><body>hi</body></html>'), /isn’t a podcast feed/);
});

test('destFor lays files out as Music/Artist/Album', () => {
    const root = path.resolve('/media/player');
    assert.equal(destFor(root, { kind: 'track', albumArtist: 'AC/DC', album: 'Live: 1992' }, '/m/01 Song.mp3'), path.join(root, 'Music', 'AC_DC', 'Live_ 1992', '01 Song.mp3'));
    assert.equal(destFor(root, { kind: 'video' }, '/v/clip.mp4'), path.join(root, 'Videos', 'clip.mp4'));

    // A folder already called Music or Videos doesn't get a second one inside.
    const music = path.resolve('/phone/Internal shared storage/Music');
    assert.equal(destFor(music, { kind: 'track', albumArtist: 'X', album: 'Y' }, '/m/a.mp3'), path.join(music, 'X', 'Y', 'a.mp3'));
    assert.equal(destFor(path.resolve('/phone/music'), { kind: 'track', albumArtist: 'X', album: 'Y' }, '/m/a.mp3'), path.resolve('/phone/music/X/Y/a.mp3'));
    assert.equal(destFor(music, { kind: 'video' }, '/v/clip.mp4'), path.join(music, 'Videos', 'clip.mp4'));
    const videos = path.resolve('/phone/Videos');
    assert.equal(destFor(videos, { kind: 'video' }, '/v/clip.mp4'), path.join(videos, 'clip.mp4'));
    assert.equal(destFor(videos, { kind: 'track', albumArtist: 'X', album: 'Y' }, '/m/a.mp3'), path.join(videos, 'Music', 'X', 'Y', 'a.mp3'));
});

test('Devices sync copies pictures, into a phone’s own Pictures folder', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-pics-'));
    const src = path.join(tmp, 'src');
    fs.mkdirSync(src);
    const mk = (id, folder) => { fs.writeFileSync(path.join(src, `${id}.jpg`), id.repeat(4)); return { id, kind: 'picture', name: `${id}.jpg`, folder, size: 4 }; };
    const pictures = [mk('a', 'Trips / Rome'), mk('b', 'Pictures')];
    const library = {
        scanning: null, snapshot: () => ({ tracks: [], videos: [], pictures }),
        recordFor: (id) => pictures.find((p) => p.id === id) || null,
        pathFor: (id, kind) => (kind === 'picture' ? path.join(src, `${id}.jpg`) : null),
    };
    const start = (dir) => {
        fs.mkdirSync(dir, { recursive: true });
        const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => null });
        devices.set('phone', dir);
        return devices;
    };
    const check = async (devices, home) => {
        await devices.scan('phone');
        assert.equal((await devices.sync('phone', ['a', 'b'])).copied, 2);
        assert.equal(fs.readFileSync(path.join(home, 'Trips', 'Rome', 'a.jpg'), 'utf8'), 'aaaa');
        assert.ok(fs.existsSync(path.join(home, 'b.jpg')));
        assert.equal((await devices.sync('phone', ['a', 'b'])).skipped, 2);
        for (const full of [false, true]) {
            assert.deepEqual(await devices.scan('phone', () => {}, { full }), { files: 0, matched: 0, unknown: 0 });
            assert.deepEqual(devices.syncedMap().phone.sort(), ['a', 'b'], 'still known after a check');
            assert.equal((await devices.info('phone')).pictureBytes, 8);
        }
        fs.unlinkSync(path.join(home, 'b.jpg'));
        await devices.scan('phone', () => {}, { full: false });
        assert.deepEqual(devices.syncedMap().phone, ['a'], 'deleted on the device');
    };
    // A plain player.
    await check(start(path.join(tmp, 'player')), path.join(tmp, 'player', 'Pictures'));
    // The whole phone, and just its Music folder.
    for (const [name, dir] of [['phone1', ''], ['phone2', 'Music']]) {
        const home = path.join(tmp, name, 'Pictures');
        fs.mkdirSync(path.join(tmp, name, 'Android'), { recursive: true });
        await check(start(path.join(tmp, name, dir)), home);
        assert.ok(!fs.existsSync(path.join(tmp, name, 'Music', 'Pictures')));
    }
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Devices sync copies videos into a phone’s Movies folder', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-vids-'));
    const src = path.join(tmp, 'src', 'clip.mp4');
    fs.mkdirSync(path.dirname(src));
    fs.writeFileSync(src, 'video');
    const rec = { id: 'v', kind: 'video', title: 'clip', size: 5 }; // as the library has it: no file name
    const library = {
        scanning: null, snapshot: () => ({ tracks: [], videos: [rec], pictures: [] }),
        recordFor: (id) => (id === 'v' ? rec : null), pathFor: (id, kind) => (id === 'v' && kind === 'video' ? src : null),
    };
    for (const [name, dir, home, old] of [
        ['player', '', 'Videos'],
        ['phone1', '', 'Movies', 'Videos'],
        ['phone2', 'Music', 'Movies', 'Music/Videos'],
        ['phone3', 'Movies', 'Movies'],
    ]) {
        const phone = path.join(tmp, name), root = path.join(phone, dir), dest = path.join(phone, home, 'clip.mp4');
        fs.mkdirSync(root, { recursive: true });
        if (name !== 'player') fs.mkdirSync(path.join(phone, 'Android'));
        if (old) { fs.mkdirSync(path.join(phone, old)); fs.writeFileSync(path.join(phone, old, 'clip.mp4'), 'video'); }
        const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => null });
        devices.set('phone', root);
        await devices.scan('phone');
        assert.equal((await devices.sync('phone', ['v'])).copied, 1, name);
        assert.ok(fs.existsSync(dest), name);
        assert.equal((await devices.sync('phone', ['v'])).skipped, 1, name);
        for (const full of [false, true]) {
            await devices.scan('phone', () => {}, { full });
            assert.deepEqual(devices.syncedMap().phone, ['v'], `${name}: still known after a check`);
            assert.equal((await devices.sync('phone', ['v'])).skipped, 1, name);
        }
        fs.unlinkSync(dest);
        if (old) fs.unlinkSync(path.join(phone, old, 'clip.mp4'));
        await devices.scan('phone', () => {}, { full: false });
        assert.deepEqual(devices.syncedMap().phone, [], `${name}: deleted on the device`);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('what 0.1.3 put in a phone’s Metro Player folders is still found, and not copied again', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-oldpics-'));
    const src = path.join(tmp, 'a.jpg');
    fs.writeFileSync(src, 'aaaa');
    const rec = { id: 'a', kind: 'picture', name: 'a.jpg', folder: 'Trips', size: 4 };
    const library = { scanning: null, snapshot: () => ({ pictures: [rec] }), recordFor: () => rec, pathFor: (id, kind) => (kind === 'picture' ? src : null) };
    const old = path.join(tmp, 'phone', 'Pictures', 'Metro Player', 'Trips');
    fs.mkdirSync(old, { recursive: true });
    fs.mkdirSync(path.join(tmp, 'phone', 'Android'));
    fs.mkdirSync(path.join(tmp, 'phone', 'Music'));
    fs.writeFileSync(path.join(old, 'a.jpg'), 'aaaa');
    const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => null });
    devices.set('phone', path.join(tmp, 'phone', 'Music'));
    const rel = path.join('..', 'Pictures', 'Metro Player', 'Trips', 'a.jpg');
    Object.assign(devices.index('phone').data, { pics: { [rel]: { size: 4, mtime: 1, id: 'a' } }, picDirs: { '.': { v: 2, mtime: 1, subdirs: [], files: [] } } });
    await devices.scan('phone', () => {}, { full: false });
    assert.deepEqual(devices.syncedMap().phone, ['a']);
    assert.equal(devices.index('phone').data.picDirs, undefined);
    assert.equal((await devices.sync('phone', ['a'])).skipped, 1);
    assert.deepEqual(fs.readdirSync(path.join(tmp, 'phone', 'Pictures')), ['Metro Player']);
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Devices sync copies audiobooks with their folders, into a phone’s own Audiobooks folder', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const { Library } = require('../src/main/library');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-booksync-'));
    const shelf = path.join(tmp, 'Audiobooks');
    const library = new Library({ dataDir: path.join(tmp, 'data'), getFolders: () => [shelf] });
    // Same file name in two CD folders, a file loose on the shelf, and a name too long for a device.
    const long = `${'A very long title '.repeat(8)}- 07.m4b`;
    const names = ['Frank Herbert/Dune/CD 1/01.mp3', 'Frank Herbert/Dune/CD 2/01.mp3', 'Emma.m4b', long];
    names.forEach((n, i) => {
        const file = path.join(shelf, n);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'x'.repeat(10 + i));
        library.store.data.items[file] = { id: `b${i}`, kind: 'book', file: path.basename(n), size: 10 + i, mtime: 1, title: n };
    });
    library.reindex();
    const ids = ['b0', 'b1', 'b2', 'b3'];
    const start = (dir) => {
        fs.mkdirSync(dir, { recursive: true });
        const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => null });
        devices.set('phone', dir);
        return devices;
    };
    const check = async (devices, home) => {
        await devices.scan('phone');
        const r = await devices.sync('phone', ids);
        assert.deepEqual([r.copied, r.failed], [4, 0]);
        assert.equal(fs.statSync(path.join(home, 'Frank Herbert/Dune/CD 2/01.mp3')).size, 11);
        assert.ok(fs.existsSync(path.join(home, 'Emma.m4b')));
        const cut = fs.readdirSync(home).find((f) => f.startsWith('A very'));
        assert.equal(cut.length, 120);
        assert.ok(cut.endsWith('- 07.m4b'));
        assert.equal((await devices.sync('phone', ids)).skipped, 4);
        for (const full of [false, true]) {
            await devices.scan('phone', () => {}, { full });
            assert.deepEqual(devices.syncedMap().phone.sort(), ids, 'still known after a check');
        }
        assert.equal((await devices.info('phone')).bookBytes, 46);
        fs.unlinkSync(path.join(home, 'Emma.m4b'));
        await devices.scan('phone', () => {}, { full: false });
        assert.deepEqual(devices.syncedMap().phone.sort(), ['b0', 'b1', 'b3'], 'deleted on the device');
        assert.equal((await devices.sync('phone', ids)).copied, 1, 'and copied again');
        // Another book with an 01.mp3 of the same size, which isn't in the collection.
        const other = path.join(home, 'Other', '01.mp3');
        fs.mkdirSync(path.dirname(other));
        fs.writeFileSync(other, 'x'.repeat(10));
        await devices.scan('phone');
        const gone = await devices.remove('phone', ids);
        assert.deepEqual([gone.deleted.sort(), gone.failed, gone.missing], [ids, [], []]);
        assert.deepEqual(fs.readdirSync(home), ['Other'], 'the books and their folders are gone, the other book stays');
        assert.deepEqual(devices.syncedMap().phone, []);
        fs.rmSync(path.dirname(other), { recursive: true });
        await devices.scan('phone');
        await devices.sync('phone', ids);
        await devices.remove('phone', ids);
        assert.ok(fs.existsSync(home), 'the audiobooks folder itself stays');
        assert.equal(fs.readdirSync(home).length, 0);
    };
    await check(start(path.join(tmp, 'player')), path.join(tmp, 'player', 'Audiobooks'));
    for (const [name, dir] of [['phone1', ''], ['phone2', 'Music']]) {
        const home = path.join(tmp, name, 'Audiobooks');
        fs.mkdirSync(path.join(tmp, name, 'Android'), { recursive: true });
        await check(start(path.join(tmp, name, dir)), home);
        assert.ok(!fs.existsSync(path.join(tmp, name, 'Music', 'Audiobooks')));
    }
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('book files with the same name and size are told apart by their folders', () => {
    const { matchFiles } = require('../src/main/devices');
    const book = (id, bookDir) => ({ id, kind: 'book', file: '01.mp3', size: 5, bookDir });
    const recs = [book('dune', 'Herbert/Dune'), book('emma', 'Austen/Emma'), book('d1', 'Set A/CD 1'), book('d2', 'Set B/CD 1')];
    const at = (p) => matchFiles(recs, [{ kind: 'book', path: p, size: 5 }])[0] || null;
    assert.equal(at('Audiobooks/Metro Player/Austen/Emma/01.mp3'), 'emma');
    assert.equal(at('Audiobooks/Dune/01.mp3'), 'dune', 'copied by hand without the author');
    assert.equal(at('Audiobooks/Set B/CD 1/01.mp3'), 'd2');
    assert.equal(at('Audiobooks/Elsewhere/CD 1/01.mp3'), null, 'could be either');
    assert.equal(at('Audiobooks/Walden/01.mp3'), null);
});

test('bookDirFor gives a book’s folders below its audiobook folder', () => {
    const { Library } = require('../src/main/library');
    const dataDir = require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'metro-bookdir-'));
    const l = new Library({ dataDir, getFolders: () => ['/m', '/books'], getBookFolders: () => ['/books'] });
    assert.equal(l.bookDirFor('/books/Herbert/Dune/01.mp3'), 'Herbert/Dune');
    assert.equal(l.bookDirFor('/books/Dune.m4b'), '');
    assert.equal(l.bookDirFor('/m/Audio Books/Dune/01.mp3'), 'Dune');
    assert.equal(l.bookDirFor('/m/Herbert/Dune/01.m4b'), 'Herbert/Dune', 'a book among music');
});

test('isNetworkFolder spots GNOME network mounts and passes local folders', async () => {
    const { isNetworkFolder } = require('../src/main/library');
    if (process.platform === 'linux') assert.equal(await isNetworkFolder('/run/user/1000/gvfs/smb-share:server=nas,share=music'), true);
    assert.equal(await isNetworkFolder(require('os').tmpdir()), false);
});

test('limiter runs at most n tasks at once', async () => {
    const { limiter } = require('../src/main/library');
    const limit = limiter(2);
    let active = 0, peak = 0;
    const task = () => limit(async () => {
        active++; peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
    });
    await Promise.all(Array.from({ length: 7 }, task));
    assert.equal(peak, 2);
});

test('Library scans a tree and watches each folder without a recursive watch', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Library } = require('../src/main/library');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-lib-'));
    const root = path.join(tmp, 'media');
    for (const d of ['a/b', 'c']) fs.mkdirSync(path.join(root, d), { recursive: true });
    fs.writeFileSync(path.join(root, 'a/b/clip.mp4'), 'x');
    fs.writeFileSync(path.join(root, 'c/pic.jpg'), 'x');
    const lib = new Library({ dataDir: path.join(tmp, 'data'), getFolders: () => [root, path.join(tmp, 'missing')] });
    const seen = [];
    lib.on('progress', (p) => seen.push(p));
    await lib.scan();
    const snap = lib.snapshot();
    assert.equal(snap.videos.length, 1);
    assert.equal(snap.pictures.length, 1);
    assert.ok(seen.at(-1).finished);
    assert.deepEqual([...lib.dirs.get(root)].sort(), [root, path.join(root, 'a'), path.join(root, 'a/b'), path.join(root, 'c')].sort());
    lib.watch(true);
    await lib.applyWatchers();
    if (process.platform === 'linux') assert.equal(lib.watchers.length, 4);
    lib.watch(false);
    await lib.applyWatchers();
    assert.equal(lib.watchers.length, 0);
    lib.store.flush();
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Library scans only the folders asked for, and drops removed folders', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Library } = require('../src/main/library');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-lib-'));
    const a = path.join(tmp, 'a'), b = path.join(tmp, 'b');
    for (const d of [a, b]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(a, 'one.mp4'), 'x');
    fs.writeFileSync(path.join(b, 'two.mp4'), 'x');
    let folders = [a, b];
    const lib = new Library({ dataDir: path.join(tmp, 'data'), getFolders: () => folders });
    const names = () => lib.snapshot().videos.map((v) => v.title).sort();
    await lib.startup(); // both local: checked straight away
    assert.deepEqual(names(), ['one', 'two']);
    assert.ok(lib.dirStore.data.checked[a] && lib.dirStore.data.checked[b]);
    fs.rmSync(path.join(b, 'two.mp4'));
    await lib.scan({ full: false, roots: [a] });
    assert.deepEqual(names(), ['one', 'two'], 'b was not walked, so its song stays');
    await lib.scan({ full: false, roots: [b] });
    assert.deepEqual(names(), ['one']);
    fs.writeFileSync(path.join(b, 'three.mp4'), 'x');
    await lib.scan({ full: false, roots: [b] });
    folders = [b];
    await lib.scan({ full: false, roots: [] });
    assert.deepEqual(names(), ['three'], 'a left the collection');
    assert.deepEqual(Object.keys(lib.dirStore.data.checked), [b]);
    lib.flush();
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('norm ignores case, accents, punctuation and a leading "the"', () => {
    const { norm } = require('../src/main/devices');
    assert.equal(norm('Beyoncé — Déjà Vu!'), norm('beyonce deja vu'));
    assert.equal(norm('The Saltwater Choir'), norm('saltwater choir'));
    assert.equal(norm('Salt & Pepper'), norm('salt and pepper'));
    assert.notEqual(norm('Afterglow'), norm('Afterglow (Live)'));
});

test('matchByTags needs the artist and title, then the album or a close length', () => {
    const { buildLookup, matchByTags } = require('../src/main/devices');
    const studio = { id: 's', kind: 'track', file: 'a.flac', size: 9, artist: 'Halcyon Drive', albumArtist: 'Halcyon Drive', album: 'Afterglow Static', title: 'Neon Rain', duration: 200 };
    const live = { ...studio, id: 'l', file: 'b.flac', album: 'Live at the Pier', duration: 260 };
    const feat = { ...studio, id: 'f', file: 'c.flac', artist: 'Halcyon Drive feat. Juniper Vale', title: 'Overpass', album: 'Afterglow Static' };
    const lk = buildLookup([studio, live, feat]);
    assert.equal(matchByTags(lk, { artist: 'halcyon drive', album: 'Live at the Pier', title: 'neon rain', duration: 259 })?.id, 'l');
    assert.equal(matchByTags(lk, { artist: 'Halcyon Drive', album: 'Greatest Hits', title: 'Neon Rain', duration: 201 })?.id, 's');
    assert.equal(matchByTags(lk, { artist: 'Halcyon Drive', album: 'Greatest Hits', title: 'Neon Rain', duration: 230 }), null);
    assert.equal(matchByTags(lk, { artist: 'Someone Else', album: 'Afterglow Static', title: 'Neon Rain' }), null);
    // An album artist on the device copy finds a song whose track artist differs.
    assert.equal(matchByTags(lk, { artist: 'Juniper Vale', albumArtist: 'Halcyon Drive', album: 'Afterglow Static', title: 'Overpass' })?.id, 'f');
    assert.equal(matchByTags(lk, null), null);
});

test('Devices scan finds music already on a device, then drops it when deleted', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-dev-'));
    const dev = path.join(tmp, 'player');
    const put = (rel, body) => { fs.mkdirSync(path.dirname(path.join(dev, rel)), { recursive: true }); fs.writeFileSync(path.join(dev, rel), body); };
    const rec = (id, o) => ({ id, kind: 'track', size: 5, artist: 'Static Bloom', albumArtist: 'Static Bloom', album: 'Chroma Drift', duration: 100, ...o });
    const tracks = [
        rec('t1', { file: '01 Chroma.mp3', title: 'Chroma' }),            // where sync puts it
        rec('t2', { file: '02 Drift.mp3', title: 'Drift' }),              // same name and size, other folder
        rec('t3', { file: '03 Prism Break.flac', title: 'Prism Break', size: 50 }), // converted copy, found by tags
        rec('t4', { file: '04 Slow Build.mp3', title: 'Slow Build' }),    // not on the device
    ];
    const library = {
        scanning: null,
        snapshot: () => ({ tracks, videos: [] }),
        recordFor: (id) => tracks.find((t) => t.id === id) || null,
        pathFor: () => null,
    };
    const state = { data: { devices: {} }, save() {} };
    put('Music/Static Bloom/Chroma Drift/01 Chroma.mp3', '12345');
    put('Old Sync/drift folder/02 Drift.mp3', '12345');
    put('Music/SB/03 prism.m4a', 'aac');
    put('Music/Other/Unknown Song.mp3', 'zz');
    put('Music/notes.txt', 'not media');
    let tagReads = 0;
    const tags = {
        'Music/SB/03 prism.m4a': { artist: 'Static Bloom', album: 'Chroma Drift', title: 'Prism Break', duration: 101 },
        'Music/Other/Unknown Song.mp3': { artist: 'Nobody', album: 'Odds', title: 'Unknown Song' },
    };
    const devices = new Devices({ state, library, dataDir: path.join(tmp, 'data'), readTags: async (p) => { tagReads++; return tags[path.relative(dev, p).split(path.sep).join('/')]; } });
    devices.set('device', dev);

    const phases = new Set();
    const r = await devices.scan('device', (p) => phases.add(p.phase));
    assert.deepEqual(r, { files: 4, matched: 3, unknown: 1 });
    assert.deepEqual(devices.syncedMap().device.sort(), ['t1', 't2', 't3']);
    assert.equal(tagReads, 2, 'only files the path and size checks missed get their tags read');
    assert.ok(phases.has('tags'));
    const info = await devices.info('device');
    assert.equal(info.unknown, 1);
    assert.ok(info.scanned);

    // A second scan reuses the index: no tags are read again.
    await devices.scan('device');
    assert.equal(tagReads, 2);

    // Deleting a song on the device takes away its icon.
    fs.rmSync(path.join(dev, 'Old Sync'), { recursive: true });
    await devices.scan('device');
    assert.deepEqual(devices.syncedMap().device.sort(), ['t1', 't3']);

    // A song that joins the collection later matches without a rescan.
    tracks.push(rec('t5', { file: 'x.mp3', artist: 'Nobody', albumArtist: 'Nobody', album: 'Odds', title: 'Unknown Song', size: 99 }));
    assert.deepEqual(devices.resolve('device'), { files: 3, matched: 3, unknown: 0 });

    // The index survives a restart and resets when the folder changes.
    devices.flush();
    const again = new Devices({ state, library, dataDir: path.join(tmp, 'data'), readTags: async () => { tagReads++; return null; } });
    assert.equal(Object.keys(again.index('device').data.files).length, 3);
    again.set('device', path.join(tmp, 'elsewhere'));
    assert.equal(Object.keys(again.index('device').data.files).length, 0);
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Devices sync skips songs already on the device in another folder', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-dev-'));
    const dev = path.join(tmp, 'player'), src = path.join(tmp, 'src');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'a.mp3'), 'aaaaa');
    fs.writeFileSync(path.join(src, 'b.mp3'), 'bbbbb');
    fs.mkdirSync(path.join(dev, 'Elsewhere'), { recursive: true });
    fs.writeFileSync(path.join(dev, 'Elsewhere', 'a.mp3'), 'aaaaa');
    const tracks = ['a', 'b'].map((n) => ({ id: n, kind: 'track', file: `${n}.mp3`, size: 5, artist: 'X', albumArtist: 'X', album: 'Y', title: n }));
    const library = {
        scanning: null,
        snapshot: () => ({ tracks, videos: [] }),
        recordFor: (id) => tracks.find((t) => t.id === id) || null,
        pathFor: (id) => path.join(src, `${id}.mp3`),
    };
    const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => null });
    devices.set('device', dev);
    await devices.scan('device');
    const r = await devices.sync('device', ['a', 'b']);
    assert.equal(r.copied, 1);
    assert.equal(r.skipped, 1);
    assert.ok(!fs.existsSync(path.join(dev, 'Music', 'X', 'Y', 'a.mp3')), 'no second copy of a');
    assert.ok(fs.existsSync(path.join(dev, 'Music', 'X', 'Y', 'b.mp3')));
    // The copied file is in the index, so a rescan matches it without reading tags.
    assert.deepEqual((await devices.scan('device')), { files: 2, matched: 2, unknown: 0 });
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Library quick scans reuse unchanged folders and still see added, removed and flagged files', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Library } = require('../src/main/library');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-quick-'));
    const root = path.join(tmp, 'media');
    const A = path.join(root, 'Artist/Album'), B = path.join(root, 'Other');
    fs.mkdirSync(A, { recursive: true });
    fs.mkdirSync(B, { recursive: true });
    fs.writeFileSync(path.join(A, 'one.mp4'), 'x');
    fs.writeFileSync(path.join(B, 'two.mp4'), 'x');
    const lib = new Library({ dataDir: path.join(tmp, 'data'), getFolders: () => [root] });
    await lib.scan();
    assert.equal(lib.snapshot().videos.length, 2);

    // Count the folder listings a quick scan makes.
    const readdir = fs.promises.readdir;
    const listed = [];
    fs.promises.readdir = function (dir, ...rest) { listed.push(dir); return readdir.call(this, dir, ...rest); };
    try {
        await lib.scan({ full: false });
        assert.deepEqual(listed, [], 'nothing changed, so no folder is listed again');

        // Adding a file changes its folder's time: only that folder is listed.
        fs.writeFileSync(path.join(B, 'three.mp4'), 'x');
        const t = new Date(Date.now() + 5000);
        fs.utimesSync(B, t, t);
        await lib.scan({ full: false });
        assert.deepEqual(listed, [B]);
        assert.equal(lib.snapshot().videos.length, 3);

        // Deleting one does too.
        listed.length = 0;
        fs.rmSync(path.join(A, 'one.mp4'));
        const t2 = new Date(Date.now() + 10000);
        fs.utimesSync(A, t2, t2);
        await lib.scan({ full: false });
        assert.deepEqual(listed, [A]);
        assert.equal(lib.snapshot().videos.length, 2);

        // An edit in place leaves the folder's time alone: a quick scan misses it,
        // a full scan or a watcher-flagged folder catches it.
        const f = path.join(B, 'two.mp4');
        const bTime = fs.statSync(B).mtime;
        fs.writeFileSync(f, 'longer now');
        fs.utimesSync(B, bTime, bTime);
        const sizeOf = () => lib.snapshot().videos.find((v) => v.title === 'two').size;
        await lib.scan({ full: false });
        assert.equal(sizeOf(), 1);
        lib.dirty.add(B);
        await lib.scan({ full: false });
        assert.equal(sizeOf(), 10);
        fs.writeFileSync(f, 'a different length');
        fs.utimesSync(B, bTime, bTime);
        await lib.scan();
        assert.equal(sizeOf(), 18);
    } finally {
        fs.promises.readdir = readdir;
    }

    // The listings survive a restart.
    lib.flush();
    const again = new Library({ dataDir: path.join(tmp, 'data'), getFolders: () => [root] });
    assert.ok(again.dirStore.data.dirs[A]);
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Library shows songs while a scan runs and picks up where a cut-short scan stopped', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Library } = require('../src/main/library');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-live-'));
    const root = path.join(tmp, 'media');
    for (let a = 0; a < 6; a++) {
        fs.mkdirSync(path.join(root, `album${a}`), { recursive: true });
        for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(root, `album${a}`, `${i}.mp4`), 'x');
    }
    const dataDir = path.join(tmp, 'data');
    const slow = (lib, reads) => {
        const read = lib.readItem.bind(lib);
        lib.readItem = async (...a) => { reads.push(a[1]); await new Promise((r) => setTimeout(r, 15)); return read(...a); };
    };

    // Songs show up before the scan ends.
    const lib = new Library({ dataDir, getFolders: () => [root] });
    lib.publishMs = 40;
    const reads = [];
    slow(lib, reads);
    const counts = [];
    lib.on('changed', () => counts.push(lib.snapshot().videos.length));
    const scanning = lib.scan();
    // Cut it short partway, as closing the app would: save what's been read so far.
    while (reads.length < 12) await new Promise((r) => setTimeout(r, 5));
    lib.flush();
    await scanning;
    assert.ok(counts.some((n) => n > 0 && n < 30), `published part-way: ${counts}`);
    assert.equal(counts.at(-1), 30);

    // A new start (from the copy saved mid-scan) reads only the files that weren't done.
    fs.copyFileSync(path.join(dataDir, 'library.json'), path.join(tmp, 'mid.json'));
    const partial = Object.keys(JSON.parse(fs.readFileSync(path.join(tmp, 'mid.json'), 'utf8')).items).length;
    assert.ok(partial > 0 && partial < 30, `saved mid-scan: ${partial}`);
    const dataDir2 = path.join(tmp, 'data2');
    fs.mkdirSync(dataDir2);
    fs.copyFileSync(path.join(tmp, 'mid.json'), path.join(dataDir2, 'library.json'));
    const again = new Library({ dataDir: dataDir2, getFolders: () => [root] });
    const reads2 = [];
    slow(again, reads2);
    await again.scan({ full: false });
    assert.equal(reads2.length, 30 - partial);
    assert.equal(again.snapshot().videos.length, 30);
    again.flush();
    lib.flush();
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Library keeps the songs of a folder it can’t reach, and drops a deleted subfolder', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Library } = require('../src/main/library');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-offline-'));
    const share = path.join(tmp, 'share'), local = path.join(tmp, 'local');
    for (const d of [path.join(share, 'a'), path.join(share, 'b'), local]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(share, 'a', '1.mp4'), 'x');
    fs.writeFileSync(path.join(share, 'b', '2.mp4'), 'x');
    fs.writeFileSync(path.join(local, '3.mp4'), 'x');
    const lib = new Library({ dataDir: path.join(tmp, 'data'), getFolders: () => [share, local] });
    await lib.scan();
    assert.equal(lib.snapshot().videos.length, 3);

    // The share is unmounted: its songs stay.
    fs.renameSync(share, share + '-away');
    await lib.scan();
    assert.equal(lib.snapshot().videos.length, 3);
    await lib.scan({ full: false });
    assert.equal(lib.snapshot().videos.length, 3);

    // Back again, with a folder deleted in the meantime: that folder's song goes.
    fs.renameSync(share + '-away', share);
    fs.rmSync(path.join(share, 'b'), { recursive: true });
    await lib.scan();
    assert.deepEqual(lib.snapshot().videos.map((v) => v.title).sort(), ['1', '3']);
    lib.flush();
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Devices scan doesn’t wait for a collection scan, and remembers the last space figures', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-devwait-'));
    const dev = path.join(tmp, 'phone');
    fs.mkdirSync(path.join(dev, 'Music'), { recursive: true });
    fs.writeFileSync(path.join(dev, 'Music', 'a.mp3'), 'aaaaa');
    const tracks = [{ id: 'a', kind: 'track', file: 'a.mp3', size: 5, artist: 'X', albumArtist: 'X', album: 'Y', title: 'a' }];
    const library = {
        scanning: new Promise(() => {}), // a collection scan that never ends
        snapshot: () => ({ tracks, videos: [] }),
        recordFor: (id) => tracks.find((t) => t.id === id) || null,
        pathFor: () => null,
    };
    const state = { data: { devices: {} }, save() {} };
    const devices = new Devices({ state, library, readTags: async () => null });
    devices.set('phone', dev);
    const r = await Promise.race([devices.scan('phone'), new Promise((res) => setTimeout(() => res('timed out'), 2000))]);
    assert.deepEqual(r, { files: 1, matched: 1, unknown: 0 });

    const on = await devices.info('phone');
    assert.ok(on.connected && on.total > 0 && on.scannedAt);
    fs.renameSync(dev, dev + '-unplugged');
    const off = await devices.info('phone');
    assert.equal(off.connected, false);
    assert.equal(off.total, on.total, 'last known size shown while unplugged');
    assert.equal(off.synced, 1, 'last scan’s count kept');
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Devices sync into a folder named Music skips the extra Music level, and the scan matches it by path', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-musicdir-'));
    const dev = path.join(tmp, 'Internal shared storage', 'Music'), src = path.join(tmp, 'src');
    fs.mkdirSync(dev, { recursive: true });
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'a.mp3'), 'aaaaa');
    const tracks = [{ id: 'a', kind: 'track', file: 'a.mp3', size: 5, artist: 'X', albumArtist: 'X', album: 'Y', title: 'a' }];
    const library = {
        scanning: null,
        snapshot: () => ({ tracks, videos: [] }),
        recordFor: (id) => tracks.find((t) => t.id === id) || null,
        pathFor: (id) => path.join(src, `${id}.mp3`),
    };
    let tagReads = 0;
    const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => { tagReads++; return null; } });
    devices.set('phone', dev);
    assert.equal((await devices.sync('phone', ['a'])).copied, 1);
    assert.ok(fs.existsSync(path.join(dev, 'X', 'Y', 'a.mp3')));
    assert.ok(!fs.existsSync(path.join(dev, 'Music')));
    // Start fresh: forget and re-add, so only the path check can find it.
    devices.forget('phone');
    devices.set('phone', dev);
    assert.deepEqual(await devices.scan('phone'), { files: 1, matched: 1, unknown: 0 });
    assert.equal(tagReads, 0);
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Devices scan reports a rising percentage, even on a first scan with nothing to compare to', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-devpct-'));
    const dev = path.join(tmp, 'Music');
    for (let a = 0; a < 4; a++) {
        fs.mkdirSync(path.join(dev, `artist${a}`, 'album'), { recursive: true });
        for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(dev, `artist${a}`, 'album', `${i}.mp3`), 'x'.repeat(a * 3 + i + 1));
    }
    const library = { scanning: null, snapshot: () => ({ tracks: [], videos: [] }), recordFor: () => null, pathFor: () => null };
    const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => null });
    devices.set('phone', dev);
    const seen = [];
    await devices.scan('phone', (p) => seen.push([p.phase, p.percent]));
    const listing = seen.filter(([ph]) => ph === 'files').map(([, n]) => n);
    const tags = seen.filter(([ph]) => ph === 'tags').map(([, n]) => n);
    assert.ok(listing.length >= 4 && listing.every((n) => n >= 0 && n <= 50), `listing: ${listing}`);
    assert.ok(listing.at(-1) >= 49, 'listing ends at half way');
    assert.ok(tags.length && tags.every((n) => n >= 50 && n <= 99), `tags: ${tags}`);
    const all = [...listing, ...tags];
    assert.ok(all.every((n, i) => i === 0 || n >= all[i - 1]), `never goes down: ${all}`);

    // A second scan has the last file count: listing alone reaches the top when nothing's new.
    const again = [];
    await devices.scan('phone', (p) => again.push(p.percent));
    assert.ok(again.every((n, i) => i === 0 || n >= again[i - 1]), `rescan: ${again}`);
    assert.ok(again.at(-1) >= 90, `rescan: ${again}`);
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Devices quick check lists only folders whose date changed', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-devquick-'));
    const dev = path.join(tmp, 'Music');
    const A = path.join(dev, 'Artist A', 'Album'), B = path.join(dev, 'Artist B', 'Album');
    for (const d of [A, B]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(A, '1.mp3'), 'aaaaa');
    fs.writeFileSync(path.join(B, '2.mp3'), 'bbbbb');
    const tracks = [
        { id: 't1', kind: 'track', file: '1.mp3', size: 5, artist: 'Artist A', albumArtist: 'Artist A', album: 'Album', title: '1' },
        { id: 't2', kind: 'track', file: '2.mp3', size: 5, artist: 'Artist B', albumArtist: 'Artist B', album: 'Album', title: '2' },
        { id: 't3', kind: 'track', file: '3.mp3', size: 5, artist: 'Artist B', albumArtist: 'Artist B', album: 'Album', title: '3' },
    ];
    const library = { scanning: null, snapshot: () => ({ tracks, videos: [] }), recordFor: (id) => tracks.find((t) => t.id === id) || null, pathFor: () => null };
    const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, dataDir: path.join(tmp, 'data'), readTags: async () => null });
    devices.set('phone', dev);
    await devices.scan('phone'); // first scan saves every folder's listing
    devices.flush();

    const readdir = fs.promises.readdir;
    const listed = [];
    fs.promises.readdir = function (dir, ...rest) { listed.push(path.relative(dev, dir)); return readdir.call(this, dir, ...rest); };
    const quick = () => devices.scan('phone', () => {}, { full: false });
    try {
        assert.deepEqual(await quick(), { files: 2, matched: 2, unknown: 0 });
        assert.deepEqual(listed, [], 'nothing changed: no folder is listed');

        // A new file changes its folder's date: only that folder is listed again.
        fs.writeFileSync(path.join(B, '3.mp3'), 'ccccc');
        const later = new Date(Date.now() + 5000);
        fs.utimesSync(B, later, later);
        assert.deepEqual(await quick(), { files: 3, matched: 3, unknown: 0 });
        assert.deepEqual(listed, [path.join('Artist B', 'Album')]);

        // A deleted one too.
        listed.length = 0;
        fs.rmSync(path.join(A, '1.mp3'));
        const later2 = new Date(Date.now() + 10000);
        fs.utimesSync(A, later2, later2);
        assert.deepEqual(await quick(), { files: 2, matched: 2, unknown: 0 });
        assert.deepEqual(devices.syncedMap().phone.sort(), ['t2', 't3']);

        // An edit in place doesn't change the folder's date: the quick check keeps the old
        // size, the full rescan sees the new one.
        const f = path.join(B, '2.mp3'), bDate = fs.statSync(B).mtime;
        fs.writeFileSync(f, 'longer now');
        fs.utimesSync(B, bDate, bDate);
        await quick();
        assert.equal(devices.index('phone').data.files[path.join('Artist B', 'Album', '2.mp3')].size, 5);
        await devices.scan('phone');
        assert.equal(devices.index('phone').data.files[path.join('Artist B', 'Album', '2.mp3')].size, 10);
    } finally {
        fs.promises.readdir = readdir;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Devices sync updates the saved folder dates, so the next quick check lists nothing', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-syncdirs-'));
    const dev = path.join(tmp, 'Music'), src = path.join(tmp, 'src');
    fs.mkdirSync(path.join(dev, 'Old', 'Album'), { recursive: true });
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(dev, 'Old', 'Album', 'o.mp3'), 'ooooo');
    const mk = (id, artist, album) => {
        fs.writeFileSync(path.join(src, `${id}.mp3`), id.repeat(5));
        return { id, kind: 'track', file: `${id}.mp3`, size: 5, artist, albumArtist: artist, album, title: id };
    };
    const tracks = [mk('o', 'Old', 'Album'), mk('a', 'Old', 'Album'), mk('b', 'New Artist', 'New Album'), mk('c', 'Other', 'Elsewhere')];
    const library = { scanning: null, snapshot: () => ({ tracks, videos: [] }), recordFor: (id) => tracks.find((t) => t.id === id) || null, pathFor: (id) => path.join(src, `${id}.mp3`) };
    const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => null });
    devices.set('phone', dev);
    await devices.scan('phone');

    // Something else changes the device's top folder before the sync: that must still be noticed.
    fs.mkdirSync(path.join(dev, 'Other'));
    fs.writeFileSync(path.join(dev, 'Other', 'x.mp3'), 'zz');
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(dev, later, later);

    // Sync into an existing folder (Old/Album) and new ones (New Artist/New Album).
    const r = await devices.sync('phone', ['a', 'b']);
    assert.equal(r.copied, 2);

    const readdir = fs.promises.readdir;
    const listed = [];
    fs.promises.readdir = function (dir, ...rest) { listed.push(path.relative(dev, dir) || '.'); return readdir.call(this, dir, ...rest); };
    try {
        const res = await devices.scan('phone', () => {}, { full: false });
        assert.deepEqual(res, { files: 4, matched: 3, unknown: 1 });
        // The top folder changed outside sync, so it and the new Other folder are listed; the
        // folders sync wrote to are not.
        assert.deepEqual(listed.sort(), ['.', 'Other'].sort());

        listed.length = 0;
        await devices.scan('phone', () => {}, { full: false });
        assert.deepEqual(listed, [], 'and after that nothing at all');
    } finally {
        fs.promises.readdir = readdir;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Library scan waits while held (a device check has the connection to itself)', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Library } = require('../src/main/library');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-hold-'));
    const root = path.join(tmp, 'media');
    fs.mkdirSync(path.join(root, 'a'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a', '1.mp4'), 'x');
    const lib = new Library({ dataDir: path.join(tmp, 'data'), getFolders: () => [root] });
    const readdir = fs.promises.readdir;
    let calls = 0;
    fs.promises.readdir = function (...a) { calls++; return readdir.apply(this, a); };
    try {
        lib.hold();
        lib.hold(); // holds nest
        let done = false;
        const scanning = lib.scan().then(() => { done = true; });
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(calls, 0, 'no folder read while held');
        lib.release();
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(done, false, 'still held once');
        lib.release();
        await scanning;
        assert.equal(lib.snapshot().videos.length, 1);
        lib.release(); // an extra release is harmless
    } finally {
        fs.promises.readdir = readdir;
    }
    lib.flush();
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Devices check cut short keeps the folders it listed, and the next one carries on', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-devresume-'));
    const dev = path.join(tmp, 'Music');
    for (let a = 0; a < 6; a++) {
        fs.mkdirSync(path.join(dev, `artist${a}`, 'album'), { recursive: true });
        fs.writeFileSync(path.join(dev, `artist${a}`, 'album', 's.mp3'), 'x'.repeat(a + 1));
    }
    const library = { scanning: null, snapshot: () => ({ tracks: [], videos: [] }), recordFor: () => null, pathFor: () => null };
    const state = { data: { devices: {} }, save() {} };
    const devices = new Devices({ state, library, dataDir: path.join(tmp, 'data'), readTags: async () => null });
    devices.set('phone', dev);

    const readdir = fs.promises.readdir;
    const listed = [];
    let unplugged = false;
    fs.promises.readdir = async function (dir, ...rest) {
        // Unplug the phone once, after six folders have been listed.
        if (listed.length === 6 && !unplugged) { unplugged = true; fs.renameSync(dev, dev + '-unplugged'); }
        listed.push(path.relative(dev, dir) || '.');
        return readdir.call(this, dir, ...rest);
    };
    try {
        assert.equal(await devices.scan('phone', () => {}, { full: false }), null, 'cut short');
        const kept = Object.keys(devices.index('phone').data.dirs).length;
        assert.equal(kept, 6, 'the six folders listed before unplugging are kept');
        fs.renameSync(dev + '-unplugged', dev);
        listed.length = 0;
        const r = await devices.scan('phone', () => {}, { full: false });
        assert.equal(r.files, 6);
        assert.equal(listed.length, 13 - 6, `only the folders not reached last time are listed: ${listed}`);
    } finally {
        fs.promises.readdir = readdir;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('Devices sync streams the file when the device can’t do a native copy (a phone on MTP)', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Devices } = require('../src/main/devices');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-mtpcopy-'));
    const dev = path.join(tmp, 'Music'), src = path.join(tmp, 'src');
    fs.mkdirSync(dev);
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'a.mp3'), Buffer.alloc(200000, 3));
    const tracks = [{ id: 'a', kind: 'track', file: 'a.mp3', size: 200000, artist: 'The Fall of Troy', albumArtist: 'The Fall of Troy', album: 'Doppelgänger', title: 'a' }];
    const library = { scanning: null, snapshot: () => ({ tracks, videos: [] }), recordFor: (id) => tracks.find((t) => t.id === id) || null, pathFor: () => path.join(src, 'a.mp3') };
    const devices = new Devices({ state: { data: { devices: {} }, save() {} }, library, readTags: async () => null });
    devices.set('phone', dev);
    const copyFile = fs.promises.copyFile;
    // What MTP does: copyFile makes the file, can't set its permissions, removes it and fails.
    fs.promises.copyFile = async (s, d) => {
        fs.writeFileSync(d, '');
        fs.unlinkSync(d);
        throw Object.assign(new Error('ENOTSUP: operation not supported on socket'), { code: 'ENOTSUP' });
    };
    try {
        const r = await devices.sync('phone', ['a']);
        assert.equal(r.copied, 1);
        assert.equal(r.error, null);
        assert.equal(fs.statSync(path.join(dev, 'The Fall of Troy', 'Doppelgänger', 'a.mp3')).size, 200000);
        assert.deepEqual(devices.syncedMap().phone, ['a']);
    } finally {
        fs.promises.copyFile = copyFile;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('trimToImage drops stray bytes before a PNG or JPEG header', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    assert.deepEqual(trimToImage(Buffer.concat([Buffer.from([0]), png])), png);
    assert.deepEqual(trimToImage(png), png);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    assert.deepEqual(trimToImage(Buffer.concat([Buffer.from([0, 0]), jpg])), jpg);
    const bmp = Buffer.from('BMxxxxxxxxxxxxxxxxxx');
    assert.equal(trimToImage(bmp), bmp);
});

test('coverRank prefers the front cover and never picks a back or tray scan', () => {
    const { coverRank, pickCover } = require('../src/main/library');
    assert.equal(coverRank('Folder.jpg'), 0);
    assert.equal(coverRank('Altaria - Invitation - Front.jpg'), 1);
    assert.equal(coverRank('So+Divided+folder.jpg'), 2);
    assert.equal(coverRank('Season 5.jpg', '01 - Aes Dana - Season 5 (2002)'), 4);
    assert.equal(coverRank('ALTARIA Divine invitation BACK.jpg'), null);
    assert.equal(coverRank('notes.txt'), null);
    assert.equal(pickCover(['Altaria - Divinity - Back.jpg', 'Altaria - Divinity - Front(2).jpg', 'Altaria - Divinity - Front.jpg']), 'Altaria - Divinity - Front.jpg');
    assert.equal(pickCover(['AlbumArtSmall.jpg', 'Folder.jpg']), 'Folder.jpg');
    assert.equal(pickCover(['ALTARIA The Fallen Empire CD.jpg', 'Altaria - The Fallen Empire - Booklet.jpg', 'Altaria - The Fallen Empire.jpg'], '(2006) The fallen empire'), 'Altaria - The Fallen Empire.jpg');
    assert.equal(pickCover(['Back.jpg', 'Tray.png']), null);
});

test('frontCover picks the embedded front cover over other pictures', () => {
    const { frontCover } = require('../src/main/library');
    assert.equal(frontCover([{ type: 'Cover (back)' }, { type: 'Cover (front)' }]).type, 'Cover (front)');
    assert.equal(frontCover([{ type: 'Other' }]).type, 'Other');
    assert.equal(frontCover([]), null);
});

test('Library finds art in a Scans folder and above a disc folder, and checks songs scanned before', async () => {
    const fs = require('fs');
    const os = require('os');
    const { Library } = require('../src/main/library');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-art-'));
    const root = path.join(tmp, 'media');
    const jpeg = (n) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n]);
    const put = (rel, data = 'x') => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), data); };
    put('A/Album One/01 Song.mp3');
    put('A/Album One/Scans/Album One - Back.jpg', jpeg(1));
    put('A/Album One/Scans/Album One - Front.jpg', jpeg(2));
    put('A/Album Two/CD 2/01 Song.mp3');
    put('A/Album Two/Album Two.jpg', jpeg(3));
    put('A/Album Three/01 Song.mp3');
    put('A/Album Three/whatever.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 4]));
    const lib = new Library({ dataDir: path.join(tmp, 'data'), getFolders: () => [root] });
    const artOf = (rel) => lib.store.data.items[path.join(root, rel)]?.art;
    const bytes = (name) => [...fs.readFileSync(lib.artPath(name))];
    assert.equal(await lib.folderCover(path.join(root, 'A/Album One')).then(bytes).then((b) => b[4]), 2);
    assert.equal(await lib.folderCover(path.join(root, 'A/Album Two/CD 2')).then(bytes).then((b) => b[4]), 3);
    assert.equal(await lib.folderCover(path.join(root, 'A')), null, 'an artist folder is not searched upward');

    await lib.scan();
    assert.ok(artOf('A/Album One/01 Song.mp3'));
    assert.ok(artOf('A/Album Two/CD 2/01 Song.mp3'));
    assert.ok(artOf('A/Album Three/01 Song.mp3'));

    // A song scanned by an older lookup that found nothing is looked at again, once.
    const rec = lib.store.data.items[path.join(root, 'A/Album Three/01 Song.mp3')];
    rec.art = null;
    delete rec.artTry;
    let changed = 0;
    lib.on('changed', () => changed++);
    await lib.checkMissingArt();
    assert.ok(rec.art, 'old song gets art');
    assert.equal(changed, 1);
    rec.art = null;
    rec.artTry = 2;
    await lib.checkMissingArt();
    assert.equal(rec.art, null, 'already checked by this lookup: left alone');
    lib.flush();
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('deviceName reads the model from a phone’s MTP address', () => {
    const { deviceName } = require('../src/main/devices');
    assert.equal(deviceName({ name: 'my phone', path: '/run/user/1000/gvfs/mtp:host=Google_Pixel_7a_3B151JEHN05774/Internal shared storage/Music' }), 'Google Pixel 7a');
    assert.equal(deviceName({ name: 'my player', path: '/media/usb/Music' }), 'my player');
});

test('Devices.autoLink makes a USB phone and its Wi-Fi pairing one device, and keeps a manual unlink', () => {
    const { Devices } = require('../src/main/devices');
    const state = { data: { devices: {} }, save() {} };
    const devices = new Devices({ state, library: { recordFor: () => null } });
    devices.set('phone', '/run/user/1000/gvfs/mtp:host=Google_Pixel_7a_3B151JEHN05774/Internal shared storage/Music');
    devices.set('device', '/media/usb/Music');
    const phones = [{ id: 'p1', name: 'Pixel 7a' }, { id: 'p2', name: 'Galaxy S24' }];
    assert.equal(devices.autoLink(phones), true);
    assert.equal(devices.get('phone').wifi, 'p1');
    assert.equal(devices.get('device').wifi, undefined);
    assert.equal(devices.autoLink(phones), false, 'nothing new');

    devices.link('phone', null); // the user keeps them apart
    assert.equal(devices.autoLink(phones), false);
    assert.equal(devices.get('phone').wifi, null);

    devices.link('phone', 'p1');
    assert.equal(devices.autoLink([phones[1]]), true, 'a forgotten phone is unlinked');
    assert.equal(devices.get('phone').wifi, undefined);
});
