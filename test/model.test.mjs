// The renderer's library model: albums from folders, copies hidden.
import test from 'node:test';
import assert from 'node:assert/strict';

// model.js imports the renderer's state module, which expects a browser.
globalThis.addEventListener ??= () => {};
globalThis.localStorage ??= { getItem: () => null, setItem() {} };
globalThis.metro ??= new Proxy({}, { get: () => () => {} });
const { M, buildLibrary, albumFolder, albumTitle, discFromFolder, related, genreNames, genresOf, djMix, deviceLibrary } = await import('../src/renderer/js/model.js');

const NAS = '/run/user/1000/gvfs/smb-share:server=nas,share=media/Music';
let next = 0;
const track = (dir, title, extra = {}) => ({
    id: `t${next++}`, kind: 'track', title, artist: 'Band', albumArtist: 'Band', album: 'Record',
    trackNo: 1, discNo: null, duration: 200, size: 1000, added: 1, dir, ...extra,
});
const build = (tracks, roots = ['/music']) => buildLibrary({ tracks, videos: [], pictures: [], roots });
const titles = (al) => al.songs.map((s) => s.title);

test('one folder is one album, whatever the artist and album tags say', () => {
    build([
        track('/music/AFI/Split EP', 'A', { trackNo: 1, album: 'Split (7")' }),
        track('/music/AFI/Split EP', 'B', { trackNo: 2, album: 'Split (7")', artist: 'Other', albumArtist: 'Other' }),
        track('/music/Band/Deluxe', 'C', { trackNo: 1, album: 'Deluxe (Japan)' }),
        track('/music/Band/Deluxe', 'D', { trackNo: 2, album: 'Deluxe (Bonus)' }),
    ]);
    assert.equal(M.albums.length, 2);
    const split = M.albums.find((a) => a.title === 'Split (7")');
    assert.deepEqual(titles(split), ['A', 'B']);
    // Each artist on a split shows it.
    assert.ok(M.artists.find((a) => a.name === 'Other').albums.includes(split));
    // Different album tags in one folder: the folder's name is the title.
    assert.ok(M.albums.some((a) => a.title === 'Deluxe'));
});

test('the same album name in two folders is two albums', () => {
    build([track('/music/Band/Live', 'A'), track('/music/Band/Studio', 'B', { duration: 100 })]);
    assert.equal(M.albums.length, 2);
    assert.notEqual(M.albums[0].id, M.albums[1].id);
});

test('CD folders join their album, in disc order', () => {
    build([
        track('/music/Band/Record/CD 2 - Live', 'Two', { trackNo: 1 }),
        track('/music/Band/Record/CD 1 - Studio', 'One', { trackNo: 1 }),
    ]);
    assert.equal(M.albums.length, 1);
    assert.deepEqual(titles(M.albums[0]), ['One', 'Two']);
});

test('side-by-side folders holding one album are joined', () => {
    build([
        track('/music/Band/Record (Disc 1)', 'One', { trackNo: 1, discNo: 1 }),
        track('/music/Band/Record (Disc 1)', 'Two', { trackNo: 2, discNo: 1 }),
        track('/music/Band/Record', 'Fourteen', { trackNo: 14, discNo: 1 }),
    ]);
    assert.equal(M.albums.length, 1);
    assert.deepEqual(titles(M.albums[0]), ['One', 'Two', 'Fourteen']);
});

test('a bonus folder inside the album folder joins it', () => {
    build([
        track('/music/Band/2011 - Record', 'One', { trackNo: 1 }),
        track('/music/Band/2011 - Record/Bonus', 'Seventeen', { trackNo: 17 }),
        track('/music/Band/2011 - Record/Bonus/Extra', 'Eighteen', { trackNo: 18 }),
    ]);
    assert.equal(M.albums.length, 1);
    assert.deepEqual(titles(M.albums[0]), ['One', 'Seventeen', 'Eighteen']);
});

test('a loose track beside its album folder joins it', () => {
    build([
        track('/music/Band', 'Ten', { trackNo: 10 }),
        track('/music/Band/Record', 'One', { trackNo: 1 }),
    ]);
    assert.equal(M.albums.length, 1);
});

test('two editions side by side stay apart', () => {
    build([
        track('/music/Band/Record', 'One', { trackNo: 1 }),
        track('/music/Band/Record (Remastered)', 'One (Remastered)', { trackNo: 1 }),
    ]);
    assert.equal(M.albums.length, 2);
});

test('a copy in another folder is shown once, the local one kept', () => {
    build([
        track(`${NAS}/Band/Record`, 'A', { id: 'nas' }),
        track('/home/me/Music/Band/Record', 'A', { id: 'local', duration: 201 }),
    ], ['/home/me/Music', NAS]);
    assert.deepEqual(M.songs.map((s) => s.id), ['local']);
    assert.equal(M.albums.length, 1);
});

test('a different length is not a copy', () => {
    build([track('/music/Band/Record', 'A'), track('/music/Band/Record (Live)', 'A', { duration: 260 })]);
    assert.equal(M.songs.length, 2);
});

test('songs loose at the top of a collection folder group by their tags', () => {
    build([
        track('/music', 'A', { album: 'One' }),
        track('/music', 'B', { album: 'Two' }),
    ]);
    assert.deepEqual(M.albums.map((a) => a.title).sort(), ['One', 'Two']);
});

test('album ids stay as they were for an album with one name', () => {
    build([track('/music/Band/Record', 'A')]);
    const before = M.albums[0].id;
    build([track('/music/Band/Record', 'A')].map(({ dir, ...r }) => r)); // the old way: no folder
    assert.equal(M.albums[0].id, before);
});

test('folder helpers', () => {
    assert.equal(albumFolder('/m/A/Record/Disc 2'), '/m/A/Record');
    assert.equal(albumFolder('/m/A/Record'), '/m/A/Record');
    assert.equal(albumFolder('C:\\Music\\A\\Record\\CD1'), 'C:\\Music\\A\\Record');
    assert.equal(discFromFolder('/m/A/Record/CD 2 - Live'), 2);
    assert.equal(discFromFolder('/m/A/Record'), null);
    assert.equal(albumTitle('Amplified Disc 2'), 'Amplified');
    assert.equal(albumTitle('Record (CD1)'), 'Record');
    assert.equal(albumTitle('Discovery'), 'Discovery');
});

test('a song is in every genre its tag names', () => {
    assert.deepEqual(genreNames('Rock / Pop'), ['Rock', 'Pop']);
    assert.deepEqual(genreNames('Heavy Metal | Folk Metal'), ['Heavy Metal', 'Folk Metal']);
    assert.deepEqual(genreNames('Alternative, IDM;Hip-Hop\\R&B'), ['Alternative', 'IDM', 'Hip-Hop', 'R&B']);
    assert.deepEqual(genreNames('Pop/pop/'), ['Pop']);
    assert.deepEqual(genreNames(' , '), []);
    assert.deepEqual(genreNames(null), []);

    build([
        track('/music/A', 'Both', { genre: 'Rock / pop' }),
        track('/music/A', 'Only', { genre: 'Pop', trackNo: 2 }),
        track('/music/A', 'Again', { genre: 'Pop', trackNo: 3 }),
        track('/music/B', 'Junk', { genre: ',' }),
        track('/music/B', 'None', { trackNo: 2 }),
    ]);
    // Named as it's most often spelled, with songs that have no genre last.
    assert.deepEqual(M.genres.map((g) => [g.name, g.songs.map((s) => s.title), g.albums.length]), [
        ['Pop', ['Both', 'Only', 'Again'], 1], ['Rock', ['Both'], 1], ['Unknown Genre', ['Junk', 'None'], 1],
    ]);
    assert.deepEqual(M.songs[0].genres.map((g) => g.name), ['Rock', 'Pop']);
});

test('genre tags are split and spelled one way', () => {
    assert.deepEqual(genresOf('Heavy Metal | Power Metal'), ['heavy metal', 'power metal']);
    assert.deepEqual(genresOf('Hip-Hop/Rap'), ['hip hop']);
    assert.deepEqual(genresOf("R'n'B"), ['rnb']);
    assert.deepEqual(genresOf('Alt. Rock'), ['alternative rock']);
    assert.deepEqual(genresOf('kpop'), genresOf('K-Pop'));
    assert.deepEqual(genresOf('Other'), []);
    assert.deepEqual(genresOf('(17)'), []);
});

test('related artists share a sound; unrelated ones are left out', () => {
    const a = (name, genre, dir = name) => track('/music/' + dir, name + ' song', { artist: name, albumArtist: name, genre });
    build([
        a('Big Pop', 'Pop'), a('Big Pop', 'Pop'), a('Big Pop', 'Pop'), a('Big Pop', 'Pop'),
        a('Post Rocker', 'Post-Rock'), a('Hardcore Kid', 'Post-Hardcore'),
        a('Grim', 'Atmospheric Black Metal'), a('Frost', 'Black Metal'), a('Power', 'Power Metal'),
        a('Untagged', undefined),
    ]);
    const get = (n) => M.artists.find((x) => x.name === n);
    const names = (n) => related(get(n), 7).map((x) => x.name);
    assert.deepEqual(names('Grim'), ['Frost', 'Power']);
    // A shared modifier word ("post") isn't a shared sound, and the biggest artist isn't padding.
    assert.deepEqual(names('Post Rocker'), []);
    assert.deepEqual(names('Untagged'), []);
});

test('smart dj mixes close artists, skips songs that do not fit, and spreads artists out', () => {
    const songs = (name, genre, n, album = name) => Array.from({ length: n }, (_, i) => track('/music/' + album, name + ' ' + i, { artist: name, albumArtist: name, genre, trackNo: i + 1 }));
    build([
        ...songs('Seed', 'Black Metal', 50),
        ...songs('Close', 'Black Metal', 30), ...songs('Close', 'Synthpop', 10, 'Close Side Project'),
        ...songs('Also Close', 'Black Metal', 30),
        ...songs('Pop Star', 'Pop', 100),
    ]);
    const seed = M.artists.find((a) => a.name === 'Seed');
    const mix = djMix(seed, { seed: 7 });
    assert.equal(mix.length, 40);
    const count = (n) => mix.filter((s) => s.artist.name === n).length;
    // A third their own, even with a big catalogue; the rest from both close artists.
    assert.equal(count('Seed'), 14);
    assert.ok(count('Close') > 5 && count('Also Close') > 5);
    assert.equal(count('Pop Star'), 0);
    assert.ok(mix.every((s) => s.genre === 'Black Metal'), 'the synthpop side project is skipped');
    for (let i = 1; i < mix.length; i++) assert.notEqual(mix[i].artist, mix[i - 1].artist);
    // Without related artists, only their own songs; ok() filters songs out.
    assert.ok(djMix(seed, { withRelated: false }).every((s) => s.artist === seed));
    assert.equal(djMix(seed, { withRelated: false, ok: (s) => s.n <= 5 }).length, 5);
});

test('a device\'s library holds only its songs, and leaves the collection as it was', () => {
    build([
        track('/music/Band/Record', 'One', { trackNo: 1 }), track('/music/Band/Record', 'Two', { trackNo: 2 }),
        track('/music/The Aces/Hits', 'Three', { artist: 'The Aces', albumArtist: 'The Aces', album: 'Hits' }),
        track('/music/Zed/Else', 'Four', { artist: 'Zed', albumArtist: 'Zed', album: 'Else' }),
    ]);
    const d = deviceLibrary(M.songs.filter((s) => ['Two', 'Three'].includes(s.title)));
    assert.deepEqual(d.artists.map((a) => a.name), ['The Aces', 'Band']);
    const rec = d.albums.find((a) => a.title === 'Record'), full = M.albums.find((a) => a.title === 'Record');
    assert.equal(rec.id, full.id);
    assert.deepEqual(titles(rec), ['Two']);
    assert.deepEqual(titles(full), ['One', 'Two']);
    assert.equal(d.byId.get(rec.id), rec);
    assert.equal(d.songs.length, 2);
});
