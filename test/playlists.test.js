'use strict';
// Playlists on devices: the .m3u8 files written over USB and the playlists sent over Wi-Fi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildM3u8, idOf, relFrom, playlistDirRel, playlistFileName, cleanPlaylists } = require('../src/main/playlists');
const { Devices } = require('../src/main/devices');

test('a playlist file is extended M3U with its name, id and relative paths', () => {
    const text = buildM3u8({ id: 'pl1', name: 'Road\ntrip' }, [
        { path: '../AC_DC/Live/one.mp3', duration: 215.4, artist: 'AC/DC', title: 'One' },
        { path: '../X/Y/two.flac', duration: null, artist: '', title: 'Two' },
    ]);
    assert.equal(text, '#EXTM3U\n#PLAYLIST:Road trip\n#EXTMETRO-ID:pl1\n#EXTINF:215,AC/DC - One\n../AC_DC/Live/one.mp3\n#EXTINF:-1,Two\n../X/Y/two.flac\n');
    assert.equal(idOf(text), 'pl1');
    assert.equal(idOf('#EXTM3U\nsong.mp3\n'), null);
});

test('playlists go in Music/Playlists, or Playlists when the device folder is Music', () => {
    assert.equal(playlistDirRel('/media/player'), path.join('Music', 'Playlists'));
    assert.equal(playlistDirRel('/run/user/1000/gvfs/mtp:host=Pixel/Internal shared storage/Music'), 'Playlists');
    assert.equal(relFrom(path.join('Music', 'Playlists'), path.join('Music', 'A', 'B', 'c.mp3')), '../A/B/c.mp3');
    assert.equal(playlistFileName('AC/DC: best?'), 'AC_DC_ best_.m3u8');
    assert.equal(playlistFileName('  '), 'Playlist.m3u8');
});

test('playlists from the renderer are checked before use', () => {
    assert.deepEqual(cleanPlaylists([{ id: 'a', name: 'A', ids: ['s1', 2, 's2'] }, { id: 3, name: 'B', ids: [] }, null, { id: 'c', name: 'C' }]), [
        { id: 'a', name: 'A', ids: ['s1', 's2'] },
    ]);
    assert.deepEqual(cleanPlaylists('nope'), []);
});

function setup() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-pl-'));
    const dev = path.join(tmp, 'player'), src = path.join(tmp, 'src');
    fs.mkdirSync(src);
    const tracks = ['a', 'b', 'c'].map((n) => ({ id: n, kind: 'track', file: `${n}.mp3`, size: 5, artist: 'X', albumArtist: 'X', album: 'Y', title: n.toUpperCase(), duration: 61 }));
    for (const t of tracks) fs.writeFileSync(path.join(src, t.file), 'xxxxx');
    // b is already on the device, in another folder.
    fs.mkdirSync(path.join(dev, 'Old'), { recursive: true });
    fs.writeFileSync(path.join(dev, 'Old', 'b.mp3'), 'xxxxx');
    const library = {
        scanning: null,
        snapshot: () => ({ tracks, videos: [] }),
        recordFor: (id) => tracks.find((t) => t.id === id) || null,
        pathFor: (id) => (tracks.some((t) => t.id === id) ? path.join(src, `${id}.mp3`) : null),
    };
    const state = { data: { devices: {} }, save() {} };
    const devices = new Devices({ state, library, readTags: async () => null });
    devices.set('device', dev);
    return { tmp, dev, devices, state };
}

test('syncing a playlist over USB copies its songs and writes it where they are', async () => {
    const { tmp, dev, devices } = setup();
    await devices.scan('device');
    const pl = { id: 'pl1', name: 'Mix', ids: ['a', 'b', 'a'] };
    const r = await devices.sync('device', ['a', 'b'], () => {}, [pl]);
    assert.equal(r.copied, 1);
    assert.equal(r.playlists, 1);
    const file = path.join(dev, 'Music', 'Playlists', 'Mix.m3u8');
    assert.equal(fs.readFileSync(file, 'utf8'), [
        '#EXTM3U', '#PLAYLIST:Mix', '#EXTMETRO-ID:pl1',
        '#EXTINF:61,X - A', '../X/Y/a.mp3',
        '#EXTINF:61,X - B', '../../Old/b.mp3',
        '#EXTINF:61,X - A', '../X/Y/a.mp3', '',
    ].join('\n'));
    assert.deepEqual(devices.playlistsOn('device'), [{ id: 'pl1', name: 'Mix' }]);
    assert.deepEqual((await devices.info('device')).playlists, [{ id: 'pl1', name: 'Mix' }]);

    assert.deepEqual(devices.playlistSongs('device'), [{ id: 'pl1', name: 'Mix', ids: ['a', 'b', 'a'] }]);

    // Renamed and synced again: the old file goes, and songs not on the device are left out.
    await devices.sync('device', [], () => {}, [{ id: 'pl1', name: 'Mix 2', ids: ['c', 'a'] }]);
    assert.ok(!fs.existsSync(file));
    assert.match(fs.readFileSync(path.join(dev, 'Music', 'Playlists', 'Mix 2.m3u8'), 'utf8'), /#EXTINF:61,X - A\n\.\.\/X\/Y\/a\.mp3\n$/);
    assert.deepEqual(devices.playlistSongs('device'), [{ id: 'pl1', name: 'Mix 2', ids: ['a'] }]);
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('two playlists whose names make the same file name get separate files', async () => {
    const { tmp, dev, devices } = setup();
    await devices.sync('device', ['a'], () => {}, [{ id: 'p-0001', name: 'A/B', ids: ['a'] }, { id: 'p-0002', name: 'A_B', ids: ['a'] }]);
    assert.deepEqual(fs.readdirSync(path.join(dev, 'Music', 'Playlists')).sort(), ['A_B (0002).m3u8', 'A_B.m3u8']);
    fs.rmSync(tmp, { recursive: true, force: true });
});
