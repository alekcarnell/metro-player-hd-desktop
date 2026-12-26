// Generated cover art for albums, videos and podcasts that have none.
// Deterministic: the same name always draws the same cover.
import { rng, hash } from './util.js';

const PALETTES = [
    ['#170a33', '#ff3d8b', '#ffcc4d'], ['#0c1f3f', '#2ec4d6', '#f2f2f2'], ['#2a1a12', '#d9481c', '#f0e0c0'],
    ['#2f3b2a', '#c9a66b', '#efe6d2'], ['#1d2330', '#f2a541', '#f7e7c6'], ['#101820', '#f4f1de', '#e07a5f'],
    ['#ff9f80', '#ffe066', '#3d5a80'], ['#2b9348', '#f9f7f3', '#ff595e'], ['#1a0033', '#ff00a8', '#00e5ff'],
    ['#cfd8dc', '#607d8b', '#ffffff'], ['#3b1f0f', '#e8a33d', '#f6e3c5'], ['#0a2a3a', '#5fb3b3', '#e8f1f2'],
    ['#120d1f', '#7b2ff7', '#ff6ec7'], ['#0d1b2a', '#415a77', '#e0e1dd'], ['#7a1f1f', '#f4a259', '#f8edd0'],
    ['#111111', '#c6ff00', '#888888'],
];

function draw(x, w, h, pal, st, seed) {
    const r = rng(seed);
    const [A, B, C] = pal;
    const m = Math.min(w, h);
    x.globalAlpha = 1;
    x.fillStyle = A; x.fillRect(0, 0, w, h);
    switch (st) {
    case 0: {
        const g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, A); g.addColorStop(1, B);
        x.fillStyle = g; x.fillRect(0, 0, w, h);
        x.fillStyle = C; x.beginPath(); x.arc(w * (0.35 + r() * 0.3), h * 0.56, m * (0.2 + r() * 0.1), 0, 7); x.fill();
        x.fillStyle = A; for (let i = 0; i < 9; i++) x.fillRect(0, h * (0.6 + i * 0.045), w, 2 + i * 1.3);
        break;
    }
    case 1: {
        x.save(); x.translate(w / 2, h / 2); x.rotate(-Math.PI / 4 + (r() - 0.5) * 0.4);
        let p = -w;
        while (p < w) {
            const bw = m * (0.03 + r() * 0.12);
            x.fillStyle = r() < 0.5 ? B : C; x.globalAlpha = 0.6 + r() * 0.4; x.fillRect(p, -w, bw, 2 * w);
            p += bw + m * (0.02 + r() * 0.08);
        }
        x.restore(); x.globalAlpha = 1;
        break;
    }
    case 2: {
        const s = w / 5;
        for (let i = 0; i < 5; i++) for (let j = 0; j < Math.ceil(h / s); j++) {
            const v = r(); x.fillStyle = v < 0.33 ? B : v < 0.66 ? C : A; x.globalAlpha = 0.35 + r() * 0.65;
            x.fillRect(i * s + 2, j * s + 2, s - 4, s - 4);
        }
        x.globalAlpha = 1;
        break;
    }
    case 3: {
        const cx = w * (0.2 + r() * 0.6), cy = h * (0.2 + r() * 0.6);
        for (let k = 16; k > 0; k--) { x.fillStyle = k % 5 === 0 ? C : k % 2 ? B : A; x.beginPath(); x.arc(cx, cy, k * m * 0.085, 0, 7); x.fill(); }
        break;
    }
    case 4: {
        const rects = [[0, 0, w, h]];
        for (let i = 0; i < 7; i++) {
            const k = Math.floor(r() * rects.length);
            const [a, b, c, d] = rects.splice(k, 1)[0];
            if (c > d) { const s = c * (0.3 + r() * 0.4); rects.push([a, b, s, d], [a + s, b, c - s, d]); }
            else { const s = d * (0.3 + r() * 0.4); rects.push([a, b, c, s], [a, b + s, c, d - s]); }
        }
        rects.forEach(([a, b, c, d], i) => {
            x.fillStyle = [A, B, C, B, A][i % 5]; x.fillRect(a, b, c, d);
            x.strokeStyle = A; x.lineWidth = m * 0.02; x.strokeRect(a, b, c, d);
        });
        break;
    }
    case 5: {
        for (let k = 0; k < 7; k++) {
            x.fillStyle = k % 2 ? B : C; x.globalAlpha = 0.25 + k * 0.1; x.beginPath();
            const base = h * (0.3 + k * 0.1), amp = m * (0.03 + r() * 0.05), f = ((1 + r() * 2) * Math.PI * 2) / w, ph = r() * 7;
            x.moveTo(0, h);
            for (let px = 0; px <= w; px += 4) x.lineTo(px, base + Math.sin(px * f + ph) * amp);
            x.lineTo(w, h); x.fill();
        }
        x.globalAlpha = 1;
        break;
    }
    case 6: {
        const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, A); g.addColorStop(1, B);
        x.fillStyle = g; x.fillRect(0, 0, w, h);
        const s = m / 16, cx = w * r(), cy = h * r();
        x.fillStyle = C;
        for (let i = 0; i <= w / s; i++) for (let j = 0; j <= h / s; j++) {
            const rad = Math.max(0, s * 0.48 * (1 - Math.hypot(i * s - cx, j * s - cy) / m));
            if (rad > 0) { x.beginPath(); x.arc(i * s, j * s, rad, 0, 7); x.fill(); }
        }
        break;
    }
    default: {
        const n = 6, s = w / n;
        for (let i = -1; i <= n; i++) for (let j = 0; j <= Math.ceil(h / s); j++) {
            const ox = i * s + (j % 2 ? s / 2 : 0);
            x.fillStyle = [A, B, C][Math.floor(r() * 3)]; x.globalAlpha = 0.5 + r() * 0.5;
            x.beginPath(); x.moveTo(ox, j * s); x.lineTo(ox + s, j * s); x.lineTo(ox + s / 2, (j + 1) * s); x.fill();
            x.fillStyle = [A, B, C][Math.floor(r() * 3)];
            x.beginPath(); x.moveTo(ox + s, j * s); x.lineTo(ox + s / 2, (j + 1) * s); x.lineTo(ox + s * 1.5, (j + 1) * s); x.fill();
        }
        x.globalAlpha = 1;
    }
    }
    const v = x.createRadialGradient(w / 2, h / 2, m * 0.3, w / 2, h / 2, Math.max(w, h) * 0.8);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.28)');
    x.fillStyle = v; x.fillRect(0, 0, w, h);
}

const cache = new Map();
let canvas;

export function genArt(key, w = 200, h = 200) {
    const k = `${key}|${w}x${h}`;
    if (cache.has(k)) return cache.get(k);
    canvas ??= document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const seed = hash(key);
    draw(canvas.getContext('2d'), w, h, PALETTES[seed % PALETTES.length], (seed >>> 8) % 8, seed);
    const url = canvas.toDataURL('image/jpeg', 0.84);
    cache.set(k, url);
    return url;
}
