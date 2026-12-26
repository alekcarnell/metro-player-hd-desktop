'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../src/main/libraries');
const { Library } = require('../src/main/library');

test('migrate: system folders join their own library, other folders all three', () => {
    const lib = L.migrate({ folders: ['/h/Music', '/nas/media', '/h/Pictures'], bookFolders: ['/h/Audiobooks'] }, { music: '/h/Music', pictures: '/h/Pictures' });
    assert.deepEqual(lib.music, ['/h/Music', '/nas/media']);
    assert.deepEqual(lib.videos, ['/nas/media']);
    assert.deepEqual(lib.pictures, ['/nas/media', '/h/Pictures']);
    assert.deepEqual(lib.audiobooks, ['/h/Audiobooks']);
    assert.equal(lib.separate, true); // music has two folders
    assert.equal(L.migrate({ folders: ['/h/Music'] }, { music: '/h/Music' }).separate, false);
});

test('one location per library unless managed separately', () => {
    const lib = L.normalize({ music: ['/a', '/b'] });
    assert.deepEqual(lib.music, ['/a']);
    L.setLocation(lib, 'music', '/c');
    assert.deepEqual(lib.music, ['/c']);
    lib.separate = true;
    L.setLocation(lib, 'music', '/d');
    L.setLocation(lib, 'music', '/d');
    assert.deepEqual(lib.music, ['/c', '/d']);
    L.setLocation(lib, 'nope', '/e');
    L.setLocation(lib, 'videos', 'relative');
    assert.deepEqual(lib.videos, []);
    L.align(lib);
    assert.deepEqual(lib.music, ['/c']);
    assert.equal(lib.separate, false);
});

test('typeOf: the deepest library folder wins, and kinds stay in their libraries', () => {
    const lib = L.normalize({ separate: true, music: ['/m'], podcasts: ['/m/Podcasts'], videos: ['/m'] });
    assert.equal(L.typeOf(lib, '/m/a.mp3', 'audio'), 'music');
    assert.equal(L.typeOf(lib, '/m/Podcasts/show/e1.mp3', 'audio'), 'podcasts');
    assert.equal(L.typeOf(lib, '/m/clip.mp4', 'video'), 'videos');
    assert.equal(L.typeOf(lib, '/m/x.jpg', 'image'), null);
    assert.equal(L.typeOf(lib, '/mx/a.mp3', 'audio'), null);
    assert.deepEqual(L.roots(lib), ['/m', '/m/Podcasts']);
});

test('Library with libraries: each folder brings in only its kind; podcast audio is podcasts', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'libs-'));
    const music = path.join(tmp, 'Music'), pods = path.join(tmp, 'Pods');
    fs.mkdirSync(path.join(pods, 'Show'), { recursive: true });
    fs.mkdirSync(music);
    for (const f of [path.join(music, 'song.mp3'), path.join(music, 'clip.mp4'), path.join(music, 'pic.jpg'), path.join(pods, 'Show', 'ep1.mp3')]) fs.writeFileSync(f, 'x');
    const libs = L.normalize({ music: [music], podcasts: [pods] });
    const lib = new Library({ dataDir: path.join(tmp, 'data'), getLibraries: () => libs });
    await lib.scan();
    let snap = lib.snapshot();
    assert.deepEqual(snap.tracks.map((t) => path.basename(t.file || t.title)).length, 1);
    assert.equal(snap.videos.length, 0);
    assert.equal(snap.pictures.length, 0);
    assert.equal(snap.podcasts.length, 1);
    assert.equal(snap.podcasts[0].dir, path.join(pods, 'Show'));
    // Music's folder also becomes the videos library: its video joins on the next scan.
    libs.videos = [music];
    await lib.scan({ full: false });
    snap = lib.snapshot();
    assert.equal(snap.videos.length, 1);
    // And leaves again when it isn't.
    libs.videos = [];
    await lib.scan({ full: false });
    assert.equal(lib.snapshot().videos.length, 0);
    fs.rmSync(tmp, { recursive: true, force: true });
});
