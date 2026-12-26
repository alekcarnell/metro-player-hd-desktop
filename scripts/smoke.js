'use strict';
// Smoke test: runs the real app offscreen against a sample library, walks
// the main views, saves a screenshot of each and reports renderer errors.
//   node scripts/make-fixtures.js /tmp/metro-fixtures
//   METRO_FIXTURES=/tmp/metro-fixtures npx electron scripts/smoke.js
// Screenshots go to $METRO_SHOTS (default <tmp>/metro-shots).

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const fixtures = path.resolve(process.env.METRO_FIXTURES || 'fixtures');
const shots = path.resolve(process.env.METRO_SHOTS || path.join(os.tmpdir(), 'metro-shots'));
process.env.METRO_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-smoke-'));
process.env.METRO_FOLDERS = ['Music', 'Videos', 'Pictures'].map((d) => path.join(fixtures, d)).join(path.delimiter);
process.env.METRO_HIDDEN = '1';
process.env.METRO_OFFSCREEN = '1';
fs.mkdirSync(shots, { recursive: true });

// A fake player: a plain folder the "my player" icon syncs into.
const devicePath = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-device-'));
fs.writeFileSync(path.join(process.env.METRO_USER_DATA, 'state.json'), JSON.stringify({
    devices: { device: { name: 'my player', path: devicePath, synced: [] } },
    ...sampleListening(),
}));

/** A month of made-up listening for the fixture songs, so the stats page has something to draw. */
function sampleListening() {
    const { idFor, mediaKind } = require('../src/main/paths');
    const files = [];
    const walk = (d) => fs.existsSync(d) && fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p); else if (mediaKind(p) === 'audio') files.push(p);
    });
    walk(path.join(fixtures, 'Music'));
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const stats = { total: 0, kinds: { song: 0, episode: 1260, video: 300 }, songs: {}, days: {}, hours: Array(24).fill(0), weekdays: Array(7).fill(0), first: Date.now() - 34 * 864e5, skips: 9, finished: 61 };
    const playCounts = {};
    files.forEach((f, i) => {
        const n = Math.floor(rnd() * rnd() * 14) + (i % 3 === 0 ? 2 : 0);
        if (!n) return;
        playCounts[idFor(f)] = n;
        stats.songs[idFor(f)] = n * (24 + rnd() * 30);
    });
    const total = Object.values(stats.songs).reduce((a, b) => a + b, 0);
    for (let d = 0; d < 30; d++) {
        if (rnd() < 0.25) continue;
        const day = new Date(Date.now() - d * 864e5);
        const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
        const v = (total / 18) * (0.3 + rnd() * 1.4);
        stats.days[key] = v;
        stats.weekdays[day.getDay()] += v;
        const hour = [8, 9, 13, 17, 18, 21, 22, 23][Math.floor(rnd() * 8)];
        stats.hours[hour] += v * 0.7;
        stats.hours[(hour + 1) % 24] += v * 0.3;
        stats.total += v;
    }
    stats.kinds.song = stats.total;
    return { stats, playCounts };
}
const countFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .reduce((n, e) => n + (e.isDirectory() ? countFiles(path.join(dir, e.name)) : 1), 0);

require('../src/main/main.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];

async function waitFor(wc, expr, ms = 20000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (await wc.executeJavaScript(expr).catch(() => false)) return true;
        await sleep(250);
    }
    return false;
}

const STEPS = [
    ['collection', ''],
    ['album-selected', `document.querySelector('.tile[data-ref]').click()`],
    ['song-resize', `(() => {
        const h = document.querySelector('.splitter'), pane = document.querySelector('.songs-pane');
        const w0 = pane.getBoundingClientRect().width, r = h.getBoundingClientRect(), x = r.left + 5, y = r.top + 50;
        const ev = (t, dx) => h.dispatchEvent(new PointerEvent(t, {bubbles: true, button: 0, pointerId: 1, clientX: x + dx, clientY: y}));
        ev('pointerdown', 0); ev('pointermove', -150); ev('pointerup', -150);
        const w1 = pane.getBoundingClientRect().width;
        if (!(w1 > w0 + 100)) throw new Error('dragging the splitter did not widen the song column: ' + w0 + ' -> ' + w1);
    })()`],
    ['playing', `document.querySelector('#muteBtn').click(); document.querySelector('.row[data-ref]').dispatchEvent(new MouseEvent('dblclick', {bubbles: true}))`],
    ['context-menu', `(() => { const r = document.querySelector('.row[data-ref]').getBoundingClientRect(); document.querySelector('.row[data-ref]').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, clientX: r.left + 60, clientY: r.top + 10})); })()`],
    ['dynamics', `document.body.click(); document.querySelector('[data-artist]:not([data-artist=""])') && [...document.querySelectorAll('[data-artist]')].find((b) => b.textContent === 'Static Bloom').click()`],
    ['social', `document.body.click(); document.querySelector('[data-pivot="social"]').click()`],
    ['social-top', `(() => { const st = document.querySelector('.stats'); const sec = document.querySelectorAll('.st-sec')[3]; st.scrollTop += sec.getBoundingClientRect().top - st.getBoundingClientRect().top - 8; })()`],
    ['social-lists', `document.querySelector('.stats').scrollTop = 99999`],
    ['quickplay', `document.querySelector('[data-pivot="quickplay"]').click()`],
    ['now-playing', `document.querySelector('#npBtn').click()`],
    ['mixview', `document.querySelector('[data-npmode="mix"]').click()`],
    ['videos', `document.querySelector('#npBack').click(); document.querySelector('#npBack').click(); document.querySelector('[data-pivot="collection"]').click(); document.querySelector('[data-sub="videos"]').click()`],
    ['pictures', `document.querySelector('[data-sub="pictures"]').click()`],
    ['podcasts', `document.querySelector('[data-sub="podcasts"]').click()`],
    ['settings', `document.querySelector('[data-pivot="settings"]').click(); document.querySelector('[data-spane="display"]').click()`],
    ['device', `document.querySelector('[data-drop="device"]').click()`],
    ['device-music', `document.querySelector('[data-sub="music"]').click()`],
    ['sync', `document.body.click(); document.querySelector('[data-pivot="collection"]').click(); document.querySelector('[data-sub="music"]').click(); document.querySelector('.tile[data-ref]').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, clientX: 300, clientY: 200})); document.querySelector('[data-menu="sync:device"]').click()`],
    ['music-albums', `document.body.click(); document.querySelector('[data-mview="albums"]').click()`],
    ['music-songs', `document.querySelector('[data-mview="songs"]').click()`],
    ['music-genres', `document.querySelector('[data-mview="genres"]').click(); document.querySelectorAll('#genreList .list-item')[1].click()`],
    ['playlist-new', `(() => { document.querySelector('.row[data-ref]').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, clientX: 500, clientY: 300})); document.querySelector('[data-menu="pladdmenu"]').click(); document.querySelector('[data-menu="plnewwith"]').click(); })()`],
    ['playlist', `(() => {
        document.querySelector('#zdlg input').value = 'road trip'; document.querySelector('[data-zd="ok"]').click();
        document.querySelector('[data-mview="albums"]').click();
        document.querySelector('.tile[data-ref]').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, clientX: 400, clientY: 300}));
        document.querySelector('[data-menu="pladdmenu"]').click(); document.querySelector('[data-menu^="pladd:"]').click();
        document.querySelector('[data-mview="playlists"]').click();
        [...document.querySelectorAll('#plList .pl-item')].find((b) => b.textContent === 'road trip').click();
    })()`],
    ['search', `document.body.click(); const s = document.querySelector('#search'); s.value = 'night'; s.dispatchEvent(new Event('input'))`],
    ['light-theme', `document.querySelector('[data-pivot="settings"]').click(); document.querySelector('[data-spane="display"]').click(); document.querySelector('[data-theme-mode="light"]').click(); document.querySelector('#search').value = ''; document.querySelector('[data-pivot="collection"]').click()`],
    ['compact', `document.querySelector('.wc[data-act="compact"]').click()`],
];

app.whenReady().then(async () => {
    let win;
    while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(100);
    const wc = win.webContents;
    wc.on('console-message', (e) => {
        if (e.level === 'error' || e.level === 'warning') problems.push(`[console] ${e.message}`);
    });
    wc.on('render-process-gone', (_e, d) => problems.push(`[crash] ${d.reason}`));
    if (wc.isLoading()) await new Promise((r) => wc.once('did-finish-load', r));
    if (!(await waitFor(wc, `document.querySelectorAll('.tile[data-ref]').length > 0`))) problems.push('[smoke] the album grid never filled');
    await sleep(800);

    for (const [name, js] of STEPS) {
        if (js) {
            try { await wc.executeJavaScript(js); } catch (err) { problems.push(`[step ${name}] ${err.message}`); }
        }
        await sleep(name === 'playing' ? 2500 : 900);
        if (name === 'playing') {
            const pos = await wc.executeJavaScript(`document.querySelector('#tPos').textContent`);
            if (pos === '0:00') problems.push('[smoke] playback did not advance');
            else console.log(`playback position after 2.5 s: ${pos}`);
            // The aurora must be moving: two captures of the bottom strip 400 ms apart should differ.
            // Sampled three times; the sample tracks are steady noise, so any one pair can be quiet.
            const strip = { x: 0, y: 700, width: 1280, height: 100 };
            let changed = 0;
            for (let n = 0; n < 3; n++) {
                const a1 = (await wc.capturePage(strip)).toBitmap();
                await sleep(400);
                const a2 = (await wc.capturePage(strip)).toBitmap();
                let c = 0;
                for (let i = 0; i < a1.length; i += 4) if (Math.abs(a1[i] - a2[i]) + Math.abs(a1[i + 2] - a2[i + 2]) > 16) c++;
                changed = Math.max(changed, c);
            }
            if (changed < 300) problems.push(`[smoke] the aurora isn't animating (${changed} pixels changed)`);
            else console.log(`aurora animating: up to ${changed} pixels changed in 400 ms`);
        }
        if (name === 'dynamics') {
            // Play the quiet-then-loud track and compare how much glow shows above the bar in each half.
            await sleep(500);
            await wc.executeJavaScript(`[...document.querySelectorAll('.row[data-ref]')].find((r) => r.textContent.includes('Slow Build')).dispatchEvent(new MouseEvent('dblclick', {bubbles: true}))`);
            const glow = async () => {
                let best = 0;
                for (let n = 0; n < 6; n++) {
                    const bmp = (await wc.capturePage({ x: 480, y: 728, width: 120, height: 42 })).toBitmap();
                    let sum = 0;
                    for (let i = 0; i < bmp.length; i += 4) sum += Math.max(0, bmp[i] + bmp[i + 2] - 60); // B,R in BGRA
                    best = Math.max(best, sum);
                    await sleep(150);
                }
                return best;
            };
            await sleep(5000);
            const quiet = await glow();
            await sleep(9000);
            const loud = await glow();
            const ratio = loud / Math.max(1, quiet);
            if (ratio < 2) problems.push(`[smoke] the aurora doesn't follow loudness (loud/quiet glow ${ratio.toFixed(2)})`);
            else console.log(`aurora follows loudness: glow above the bar, quiet part ${quiet}, loud part ${loud}`);
        }
        if (name === 'sync') {
            const n = countFiles(devicePath);
            if (!n) problems.push('[smoke] sync copied nothing to the device folder');
            else console.log(`sync copied ${n} files to the device folder`);
        }
        if (name === 'playlist') {
            const pl = await wc.executeJavaScript(`[document.querySelector('.pl-title')?.textContent, document.querySelectorAll('#plPane .row').length]`);
            if (pl[0] !== 'road trip' || pl[1] < 2) problems.push(`[smoke] playlist not built as expected (${pl[0]}, ${pl[1]} songs)`);
            else console.log(`playlist "${pl[0]}" has ${pl[1]} songs`);
        }
        const img = await wc.capturePage();
        fs.writeFileSync(path.join(shots, `${String(STEPS.findIndex((s) => s[0] === name) + 1).padStart(2, '0')}-${name}.png`), img.toPNG());
    }

    console.log(`screenshots: ${shots}`);
    console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'no renderer errors');
    fs.rmSync(process.env.METRO_USER_DATA, { recursive: true, force: true });
    fs.rmSync(devicePath, { recursive: true, force: true });
    app.exit(problems.length ? 1 : 0);
});
