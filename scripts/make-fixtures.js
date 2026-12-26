#!/usr/bin/env node
'use strict';
// Builds a small sample library with ffmpeg, for development and the smoke
// test:  node scripts/make-fixtures.js [outDir]   (default: ./fixtures)
// Tagged MP3s with embedded covers, untagged OGG/FLAC files laid out as
// Artist/Album/track with a cover.jpg, one video and a folder of pictures.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const out = path.resolve(process.argv[2] || 'fixtures');
const ff = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

const TAGGED = [
    ['Halcyon Drive', 'Afterglow Static', 2008, 'Electronic', ['Afterglow', 'Overpass Lights', 'Satellite Heart', 'Neon Rain'], ['0x2a0a4a', '0xff3d8b']],
    ['Halcyon Drive', 'Night Bus Diaries', 2010, 'Electronic', ['Night Bus Home', 'Midnight Laundromat', 'Late Checkout'], ['0x0c1f3f', '0x2ec4d6']],
    ['Juniper Vale', 'Cedar & Smoke', 2009, 'Folk', ['Cedar Smoke', 'Pinewood', 'Firefly Jar'], ['0x2f3b2a', '0xc9a66b']],
    ['Velvet Arcade', 'High Score Romance', 2009, 'Synthpop', ['High Score', 'Pixel Kiss', 'Arcade Lights', 'Insert Coin'], ['0x1a0033', '0xff00a8']],
    ['Static Bloom', 'Chroma Drift', 2011, 'Electronic', ['Chroma', 'Drift', 'Prism Break'], ['0x120d1f', '0x7b2ff7']],
];
const UNTAGGED = [
    ['Paper Satellites', 'Orbiting Nowhere', 'ogg', ['Orbiting Nowhere', 'Gravity Well', 'Space Junk'], ['0x101820', '0xe07a5f']],
    ['The Saltwater Choir', 'Undertow', 'flac', ['Undertow', 'Breakwater'], null],
];

let freq = 220;
function cover(file, [c0, c1], size = 400) {
    ff('-f', 'lavfi', '-i', `gradients=s=${size}x${size}:c0=${c0}:c1=${c1}:x0=0:y0=0:x1=${size}:y1=${size}:d=1`, '-frames:v', '1', file);
}

const music = path.join(out, 'Music');
for (const [artist, album, year, genre, titles, colors] of TAGGED) {
    const dir = path.join(music, artist, album);
    fs.mkdirSync(dir, { recursive: true });
    const art = path.join(out, `.cover-${album}.jpg`);
    cover(art, colors);
    titles.forEach((title, i) => {
        const file = path.join(dir, `${String(i + 1).padStart(2, '0')} ${title}.mp3`);
        // A tone over pulsing pink noise: broadband like music, so the aurora has something to show.
        const d = 24 + i * 7;
        ff('-f', 'lavfi', '-i', `sine=frequency=${(freq += 37)}:duration=${d}`,
            '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.35:duration=${d}`, '-i', art,
            '-filter_complex', '[1:a]tremolo=f=2:d=0.8[n];[0:a][n]amix=inputs=2:normalize=0[a]',
            '-map', '[a]', '-map', '2:v', '-c:a', 'libmp3lame', '-b:a', '64k', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic',
            '-id3v2_version', '3', '-metadata', `title=${title}`, '-metadata', `artist=${artist}`, '-metadata', `album_artist=${artist}`,
            '-metadata', `album=${album}`, '-metadata', `date=${year}`, '-metadata', `track=${i + 1}`, '-metadata', `genre=${genre}`, file);
    });
    fs.rmSync(art);
}
// A track that is quiet (-24 dB) for 12 s, then loud, for checking that the aurora follows loudness.
{
    const file = path.join(music, 'Static Bloom', 'Chroma Drift', '04 Slow Build.mp3');
    ff('-f', 'lavfi', '-i', 'sine=frequency=262:duration=26', '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.35:duration=26',
        '-filter_complex', "[1:a]tremolo=f=2:d=0.8[n];[0:a][n]amix=inputs=2:normalize=0,volume='if(lt(t,12),0.06,2.0)':eval=frame[a]",
        '-map', '[a]', '-c:a', 'libmp3lame', '-b:a', '64k', '-id3v2_version', '3',
        '-metadata', 'title=Slow Build', '-metadata', 'artist=Static Bloom', '-metadata', 'album_artist=Static Bloom',
        '-metadata', 'album=Chroma Drift', '-metadata', 'date=2011', '-metadata', 'track=4', '-metadata', 'genre=Electronic', file);
}
for (const [artist, album, ext, titles, colors] of UNTAGGED) {
    const dir = path.join(music, artist, album);
    fs.mkdirSync(dir, { recursive: true });
    if (colors) cover(path.join(dir, 'cover.jpg'), colors);
    titles.forEach((title, i) => {
        const file = path.join(dir, `${String(i + 1).padStart(2, '0')} - ${title}.${ext}`);
        ff('-f', 'lavfi', '-i', `sine=frequency=${(freq += 41)}:duration=${30 + i * 5}`, '-map_metadata', '-1', '-c:a', ext === 'ogg' ? 'libvorbis' : 'flac', file);
    });
}

const videos = path.join(out, 'Videos', 'Home video');
fs.mkdirSync(videos, { recursive: true });
ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=8:r=25', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(videos, 'Backyard Fireworks.mp4'));
ff('-f', 'lavfi', '-i', 'testsrc=s=640x360:d=5:r=25', '-c:v', 'libvpx-vp9', '-b:v', '300k', path.join(videos, 'Snow Day Timelapse.webm'));

const pics = path.join(out, 'Pictures', 'Lisbon, May 2026');
fs.mkdirSync(pics, { recursive: true });
const palette = [['0x2d1b4e', '0xffc48a'], ['0x3f86c0', '0xe8f5f7'], ['0x5b2a4a', '0xf08a5d'], ['0x0a2a3a', '0x5fb3b3'], ['0x6f9b55', '0xfff6d5'], ['0x7a1f1f', '0xf4a259']];
palette.forEach(([c0, c1], i) => {
    ff('-f', 'lavfi', '-i', `gradients=s=1200x800:c0=${c0}:c1=${c1}:n=2:seed=${i + 3}:d=1`, '-frames:v', '1', path.join(pics, `IMG_${2040 + i}.jpg`));
});

console.log(`Sample library written to ${out}`);
