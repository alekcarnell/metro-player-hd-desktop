// Now playing: the album-art mosaic with the artist's name drifting behind,
// the video screen, and mixview.
import { $, $$, esc, hash, rng, plural, reducedMotion, shuffle } from './util.js';
import { M, get, artFor, realArt, related } from './model.js';
import { S } from './state.js';
import { P, cur } from './player.js';
import { heart } from './views.js';

let mosaicKey = '';
let pool = [];

function mosaicPool(c) {
    if (!c) return M.albums.slice(0, 40);
    if (c.kind === 'episode') return [c.pod];
    if (c.kind === 'video') return [];
    const own = c.artist.albums;
    const withArt = (list) => { const real = list.filter(realArt); return real.length ? real : list; };
    const rel = withArt(related(c.artist, 12).flatMap((a) => a.albums));
    // An artist with few or no related ones (no genre tags, say) gets other covers from the
    // library, the same ones each time for that artist, so the mosaic isn't one cover.
    if (rel.length < 12) {
        const others = M.albums.filter((al) => realArt(al) && !own.includes(al) && !rel.includes(al));
        rel.push(...shuffle(others, hash(c.artist.id)).slice(0, 12 - rel.length));
    }
    return [c.album, c.album, c.album, c.album, ...withArt(own), ...withArt(own), ...rel];
}

export function buildMosaic() {
    const c = cur();
    const m = $('#mosaic');
    const W = m.clientWidth || innerWidth, H = m.clientHeight || innerHeight;
    pool = mosaicPool(c).map(artFor).filter(Boolean);
    if (!pool.length) { m.innerHTML = ''; return; }
    const n = Math.ceil(W / 118) * Math.ceil(H / 118) + 6;
    const r = rng(hash(c ? c.id : 'none'));
    let html = '';
    for (let i = 0; i < n; i++) {
        html += `<div class="t${r() < 0.12 ? ' big' : ''}" style="background-image:url('${pool[Math.floor(r() * pool.length)]}')"></div>`;
    }
    m.innerHTML = html;
}

setInterval(() => {
    if (!S.np || S.compact || reducedMotion() || !pool.length || document.hidden) return;
    const tiles = $$('#mosaic .t');
    if (!tiles.length) return;
    const t = tiles[Math.floor(Math.random() * tiles.length)];
    t.classList.add('fade');
    setTimeout(() => {
        t.style.backgroundImage = `url('${pool[Math.floor(Math.random() * pool.length)]}')`;
        t.classList.remove('fade');
    }, 700);
}, 2200);

// ─── colour filter: warm or cool, from the album art ────────────────────────
const tones = new Map();

/** 'warm' or 'cool' for a cover: each pixel's hue votes, weighted by how vivid it is.
 *  Reds, oranges, yellows and magentas count as warm; greens, cyans and blues as cool. Grey art is warm. */
export function artTone(url) {
    if (!url) return Promise.resolve('warm');
    if (tones.has(url)) return tones.get(url);
    const p = new Promise((resolve) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => {
            try {
                const c = document.createElement('canvas');
                c.width = c.height = 32;
                const x = c.getContext('2d', { willReadFrequently: true });
                x.drawImage(im, 0, 0, 32, 32);
                const d = x.getImageData(0, 0, 32, 32).data;
                let score = 0;
                for (let i = 0; i < d.length; i += 4) {
                    const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
                    const max = Math.max(r, g, b), min = Math.min(r, g, b), ch = max - min;
                    if (ch < 0.08) continue;
                    let h = max === r ? ((g - b) / ch) % 6 : max === g ? (b - r) / ch + 2 : (r - g) / ch + 4;
                    h *= 60;
                    score += ch * Math.cos(((h - 15) * Math.PI) / 180);
                }
                resolve(score >= 0 ? 'warm' : 'cool');
            } catch { resolve('warm'); }
        };
        im.onerror = () => resolve('warm');
        im.src = url;
    });
    tones.set(url, p);
    return p;
}

function setTone(c) {
    const url = c && c.kind !== 'video' ? artFor(c) : '';
    const key = mosaicKey;
    $('#np').dataset.tone = 'warm';
    artTone(url).then((t) => { if (mosaicKey === key) $('#np').dataset.tone = t; });
}

export function updateNP(force = false) {
    const np = $('#np');
    const c = cur();
    const isVideo = c?.kind === 'video';
    np.classList.toggle('video', isVideo);
    $('#npVideo').hidden = !isVideo;
    $('#mosaic').hidden = isVideo;
    const key = c ? `${c.kind}:${c.kind === 'song' ? c.album.id : c.id}` : 'none';
    if (force || key !== mosaicKey || !$('#mosaic').children.length) { mosaicKey = key; buildMosaic(); setTone(c); }
    $('#bigName').textContent = c && !isVideo ? c.who : '';
    $('#npDj').textContent = P.dj ? `smart dj: ${P.dj}` : '';
    if (!c) {
        $('#npMain').innerHTML = '<p class="np-nothing">Nothing is playing. Go back and double-click a song.</p>';
        $('#npList').hidden = true;
        return;
    }
    fillNPList();
    const sub = c.kind === 'song' ? [c.from, c.album.year].filter(Boolean).join('  ·  ') : c.from;
    $('#npMain').innerHTML = `<div class="np-info"><img class="np-cover" src="${esc(artFor(c))}" alt=""><div class="np-text"><div class="np-t">${esc(c.title)}</div><div class="np-a">${esc(c.who)}</div><div class="np-al">${esc(sub || '')}</div>${c.kind === 'song' ? `<div class="np-heart">${heart(c.id)}</div>` : ''}</div></div>
`;
}

// Five-band animated level meter beside the playing song; it holds still while paused.
const EQ = '<span class="npl-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';

// The list being played, on the right. Very long lists show a window around the current song.
const LIST_BEFORE = 100, LIST_AFTER = 400;
function fillNPList() {
    const box = $('#npList');
    const from = Math.max(0, P.qi - LIST_BEFORE), to = Math.min(P.queue.length, P.qi + LIST_AFTER + 1);
    let html = '';
    for (let i = from; i < to; i++) {
        const it = P.queue[i], on = i === P.qi;
        html += `<button class="npl-item${on ? ' on' : ''}" data-qi="${i}"${on ? ' aria-current="true"' : ''}>${on ? EQ : ''}<span class="npl-t">${esc(it.title)}</span><span class="npl-a">${esc(it.who || '')}</span></button>`;
    }
    box.hidden = false;
    box.classList.toggle('paused', !P.playing);
    box.innerHTML = `<div class="npl-scroll">${html}</div>`;
    const on = box.querySelector('.on'), sc = box.firstElementChild;
    if (on) sc.scrollTop = on.offsetTop - sc.clientHeight / 2 + on.offsetHeight / 2;
}

export function renderMix() {
    const box = $('#mix');
    const W = box.clientWidth, H = box.clientHeight;
    if (!W || !H) return;
    const f = get(S.mixFocus) || cur()?.artist || M.artists[0];
    if (!f) { box.innerHTML = '<p class="np-nothing" style="padding:32px">Mixview needs some music in your collection.</p>'; return; }
    const cx = W / 2, cy = H / 2;
    const small = Math.min(W, H) < 520;
    const R1 = Math.min(W * 0.2, H * 0.3, 200), R2 = Math.min(W * 0.42, H * 0.44, 380);
    const als = f.albums.slice(-6), rel = related(f, small ? 5 : 7);
    const nodes = [];
    als.forEach((a, i) => {
        const ang = -Math.PI / 2 + (i - (als.length - 1) / 2) * 0.75;
        const sz = small ? 56 : 78;
        nodes.push({ x: cx + Math.cos(ang) * R1 * 1.05, y: cy + Math.sin(ang) * R1, html: `<button data-play="album:${esc(a.id)}" aria-label="Play ${esc(a.title)}" title="Play ${esc(a.title)}"><img src="${esc(artFor(a))}" alt="" width="${sz}" height="${sz}"></button><span class="l">${esc(a.title)}<small>${a.year || ''}</small></span>` });
    });
    // Related artists fill the circle except the top arc, where the albums sit.
    const half = Math.max(0.55, ((als.length - 1) / 2) * 0.75 + 0.5);
    const start = -Math.PI / 2 + half, span = Math.PI * 2 - half * 2;
    rel.forEach((a, i) => {
        const ang = start + (span * (i + 0.5)) / rel.length;
        const sz = small ? 60 : 88 - i * 4;
        nodes.push({ x: cx + Math.cos(ang) * R2, y: cy + Math.sin(ang) * R2 * 0.86, html: `<button data-mx="${esc(a.id)}" aria-label="Show ${esc(a.name)} in mixview" title="${esc(a.name)}"><img src="${esc(artFor(a))}" alt="" width="${sz}" height="${sz}"></button><span class="l">${esc(a.name)}<small>${esc(a.genre)}</small></span>` });
    });
    const csz = small ? 110 : 150;
    const lines = nodes.map((n) => `<line x1="${cx}" y1="${cy}" x2="${n.x.toFixed(1)}" y2="${n.y.toFixed(1)}"/>`).join('');
    box.innerHTML = `<svg class="lines" viewBox="0 0 ${W} ${H}" aria-hidden="true">${lines}</svg>`
        + nodes.map((n, i) => `<div class="mx" style="left:${n.x}px;top:${n.y}px;--dx:${(cx - n.x).toFixed(0)}px;--dy:${(cy - n.y).toFixed(0)}px;animation-delay:${i * 35}ms">${n.html}</div>`).join('')
        + `<div class="mx center" style="left:${cx}px;top:${cy}px"><button data-play="artist:${esc(f.id)}" aria-label="Play ${esc(f.name)}" title="Play ${esc(f.name)}"><img src="${esc(artFor(f))}" alt="" width="${csz}" height="${csz}"></button><span class="l">${esc(f.name)}<small>${[esc(f.genre), plural(f.songCount, 'song')].filter(Boolean).join('  ·  ')}</small></span></div>`;
}
