// Window backgrounds, drawn in code in the accent colours: flat planes, grids and thin lines.
// Each fills a w×h area of context x. ac = {a, b} colours (#rrggbb), al = strength. The weight sits on the
// right and along the edges, so the lists on the left stay easy to read.
import { rng } from './util.js';

const TAU = Math.PI * 2;
const clear = (hex) => `${hex}00`;
/** Smoothstep of v between lo and hi. */
const ease = (lo, hi, v) => { const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t); };

/** A gradient from colour c to clear, along x0,y0 → x1,y1. */
function fadeTo(x, c, x0, y0, x1, y1) {
    const g = x.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, c); g.addColorStop(1, clear(c));
    return g;
}
function poly(x, pts) {
    x.beginPath();
    pts.forEach(([px, py], i) => (i ? x.lineTo(px, py) : x.moveTo(px, py)));
    x.closePath(); x.fill();
}
/** A slow, smooth height field, about -1 to 1. */
const field = (u, v) => (Math.sin(u * 3.1 + v * 1.7 + 0.6) + Math.sin(u * 1.3 - v * 3.7 + 2.1) + Math.sin((u + v) * 2.3 + Math.sin(v * 2.9) * 1.2)) / 3;

/** A round lace doily of radius R at cx,cy, worked from the centre out. Every part repeats evenly around it. */
function doily(x, cx, cy, R, ac, al) {
    const thin = Math.max(0.6, R * 0.0009), bold = thin * 2;
    // Strength falls away towards the rim, so the lace is richest at its centre.
    const pen = (c, a, rad, lw = thin) => { x.strokeStyle = c; x.fillStyle = c; x.lineWidth = lw; x.globalAlpha = al * a * (1 - rad * 0.45); };
    const P = (rad, th) => [Math.cos(th) * rad * R, Math.sin(th) * rad * R];
    const ring = (rad) => { x.beginPath(); x.arc(0, 0, rad * R, 0, TAU); x.stroke(); };
    /** n dots of size d on a circle; off = 0.5 puts them between the spokes. */
    const beads = (rad, n, d, off = 0, open = false) => {
        x.beginPath();
        for (let i = 0; i < n; i++) { const [px, py] = P(rad, ((i + off) / n) * TAU); x.moveTo(px + d * R, py); x.arc(px, py, d * R, 0, TAU); }
        if (open) x.stroke(); else x.fill();
    };
    /** Runs draw() n times with +x pointing outwards along each spoke. */
    const around = (n, off, draw) => { for (let i = 0; i < n; i++) { x.save(); x.rotate(((i + off) / n) * TAU); draw(i); x.restore(); } };
    /** A pointed petal along +x from r0 to r1, half-width hw. */
    const petal = (r0, r1, hw) => {
        const a = r0 * R, b = r1 * R, k = hw * R * 1.33, d = b - a;
        x.moveTo(a, 0); x.bezierCurveTo(a + d * 0.25, -k, a + d * 0.7, -k, b, 0);
        x.bezierCurveTo(a + d * 0.7, k, a + d * 0.25, k, a, 0);
    };
    /** Netting between two circles: two sets of crossing curves, knotted where they meet. */
    const net = (r0, r1, n, turns, c, a) => {
        pen(c, a, r0);
        x.beginPath();
        for (let i = 0; i < n; i++) {
            for (const dir of [1, -1]) {
                for (let s = 0; s <= 12; s++) {
                    const [px, py] = P(r0 + ((r1 - r0) * s) / 12, ((i + (dir * turns * s) / 12) / n) * TAU);
                    if (s) x.lineTo(px, py); else x.moveTo(px, py);
                }
            }
        }
        x.stroke();
        pen(c, a * 1.5, r0);
        for (let k = 1; k < turns * 2; k++) beads(r0 + ((r1 - r0) * k) / (turns * 2), n, 0.0016, k % 2 ? 0.5 : 0);
    };
    /** Two circles with a row of beads between them. */
    const braid = (rad, n, c, a) => {
        pen(c, a, rad, bold); ring(rad - 0.009); ring(rad + 0.009);
        pen(c, a * 1.2, rad); beads(rad, n, 0.0042, 0, true); beads(rad, n, 0.0015, 0.5);
    };

    x.save();
    x.translate(cx, cy); x.lineCap = 'round'; x.lineJoin = 'round';

    // Rosette
    pen(ac.b, 0.5, 0); beads(0.022, 8, 0.0035); ring(0.012); ring(0.032);
    around(16, 0, () => {
        pen(ac.a, 0.42, 0.05, bold); x.beginPath(); petal(0.032, 0.115, 0.014); x.stroke();
        pen(ac.b, 0.36, 0.05); x.beginPath(); petal(0.045, 0.098, 0.007); x.moveTo(0.032 * R, 0); x.lineTo(0.085 * R, 0); x.stroke();
    });
    pen(ac.b, 0.45, 0.1); beads(0.112, 16, 0.004, 0.5, true);
    braid(0.13, 48, ac.a, 0.36);

    // Pointed arches, one inside the other, with a pinhole seam
    around(24, 0, () => {
        [0.019, 0.0135, 0.008].forEach((hw, k) => { pen(k % 2 ? ac.b : ac.a, 0.36, 0.18, k ? thin : bold); x.beginPath(); petal(0.142 + k * 0.008, 0.238 - k * 0.013, hw); x.stroke(); });
        pen(ac.b, 0.45, 0.18); x.beginPath();
        for (let k = 0; k < 5; k++) { const px = (0.168 + k * 0.009) * R; x.moveTo(px + 0.0016 * R, 0); x.arc(px, 0, 0.0016 * R, 0, TAU); }
        x.fill();
    });
    pen(ac.a, 0.36, 0.22); beads(0.222, 24, 0.0075, 0.5, true); beads(0.222, 24, 0.003, 0.5);
    braid(0.252, 96, ac.b, 0.32);

    net(0.262, 0.352, 72, 3, ac.a, 0.2);
    braid(0.364, 128, ac.a, 0.32);

    // Flowers joined by curling stems
    around(18, 0, () => {
        const c = 0.43 * R;
        x.save(); x.translate(c, 0);
        pen(ac.b, 0.34, 0.43);
        for (let k = 0; k < 10; k++) {
            x.rotate(TAU / 10);
            x.beginPath(); petal(0.011, 0.047, 0.0085); petal(0.016, 0.037, 0.004); x.stroke();
        }
        pen(ac.a, 0.42, 0.43, bold); x.beginPath(); x.arc(0, 0, 0.0095 * R, 0, TAU); x.stroke();
        x.beginPath(); x.arc(0, 0, 0.004 * R, 0, TAU); x.fill();
        x.restore();
    });
    around(18, 0.5, () => {
        for (const m of [1, -1]) {
            x.save(); x.scale(1, m);
            pen(ac.a, 0.34, 0.43, bold); x.beginPath();
            x.moveTo(0.376 * R, 0);
            x.bezierCurveTo(0.41 * R, 0.004 * R, 0.43 * R, 0.034 * R, 0.462 * R, 0.022 * R);
            x.bezierCurveTo(0.482 * R, 0.012 * R, 0.468 * R, -0.002 * R, 0.458 * R, 0.007 * R);
            x.stroke();
            pen(ac.b, 0.32, 0.43); x.beginPath();
            for (const [px, turn] of [[0.396, 0.75], [0.414, 0.95]]) {
                const ca = Math.cos(turn), sa = Math.sin(turn), len = 0.02 * R, y = (px - 0.39) * 0.55 * R;
                x.moveTo(px * R, y);
                x.quadraticCurveTo(px * R + ca * len * 0.2, y + sa * len, px * R + ca * len, y + sa * len);
                x.quadraticCurveTo(px * R + ca * len, y + sa * len * 0.2, px * R, y);
            }
            x.stroke();
            x.restore();
        }
    });
    braid(0.496, 180, ac.b, 0.3);

    // Broad veined leaves over fine netting
    net(0.506, 0.565, 144, 2, ac.b, 0.15);
    around(36, 0, () => {
        pen(ac.a, 0.34, 0.6, bold); x.beginPath(); petal(0.508, 0.69, 0.026); x.stroke();
        pen(ac.a, 0.28, 0.6); x.beginPath(); petal(0.518, 0.676, 0.021); x.moveTo(0.518 * R, 0); x.lineTo(0.668 * R, 0);
        for (let k = 0; k < 8; k++) {
            const px = 0.545 + k * 0.0135, hw = 0.0185 * Math.sin(Math.PI * Math.min(1, (px - 0.505) / 0.185));
            for (const m of [1, -1]) { x.moveTo(px * R, 0); x.quadraticCurveTo((px + 0.007) * R, m * hw * 0.35 * R, (px + 0.013) * R, m * hw * 0.8 * R); }
        }
        x.stroke();
    });
    around(36, 0.5, () => {
        pen(ac.b, 0.32, 0.66); x.beginPath(); petal(0.612, 0.692, 0.013); petal(0.626, 0.682, 0.007); x.stroke();
        x.beginPath(); x.arc(0.602 * R, 0, 0.004 * R, 0, TAU); x.fill();
    });
    braid(0.706, 252, ac.a, 0.3);

    net(0.716, 0.812, 180, 4, ac.a, 0.17);
    // Small stars worked into the net
    around(36, 0.5, () => {
        x.translate(0.764 * R, 0); pen(ac.b, 0.38, 0.76);
        for (let k = 0; k < 8; k++) { x.rotate(TAU / 8); x.beginPath(); petal(0.003, 0.021, 0.0042); x.stroke(); }
    });
    braid(0.824, 288, ac.b, 0.3);

    // Scalloped rim: ribbed fans edged with loops
    const n = 54, half = Math.PI / n, base = 0.836, hub = base * Math.cos(half), rim = base * Math.sin(half);
    around(n, 0, (i) => {
        x.translate(hub * R, 0); x.scale(1.75, 1);
        const c = i % 2 ? ac.b : ac.a;
        [1, 0.86, 0.5, 0.3].forEach((f, k) => { pen(c, 0.4, 0.9, k ? thin : bold); x.beginPath(); x.arc(0, 0, rim * f * R, -Math.PI / 2, Math.PI / 2); x.stroke(); });
        pen(c, 0.32, 0.9); x.beginPath();
        for (let k = -5; k <= 5; k++) { const t = (k / 12) * Math.PI; x.moveTo(Math.cos(t) * rim * 0.5 * R, Math.sin(t) * rim * 0.5 * R); x.lineTo(Math.cos(t) * rim * 0.86 * R, Math.sin(t) * rim * 0.86 * R); }
        x.stroke();
        x.beginPath();
        for (let k = -4; k <= 4; k++) { const t = (k / 10) * Math.PI, d = rim * 1.09 * R, q = rim * 0.075 * R; x.moveTo(Math.cos(t) * d + q, Math.sin(t) * d); x.arc(Math.cos(t) * d, Math.sin(t) * d, q, 0, TAU); }
        x.stroke();
    });
    x.restore();
}

export const WALLPAPERS = {
    /** A large doily hung from the top-right corner, with a smaller one showing from behind it. */
    lace(x, w, h, ac, al) {
        const cx = w * 0.85, cy = h * 0.1, R = Math.min(w * 0.66, h * 1.05);
        doily(x, cx, cy, R, ac, al * 0.58);
        x.beginPath(); x.rect(0, 0, w, h); x.arc(cx, cy, R * 0.845, 0, TAU); x.clip('evenodd');
        doily(x, w * 0.2, h * 1.1, R * 0.56, ac, al * 0.4);
    },

    /** Tall slanted sheets, crisp on one edge and fading out behind it. */
    planes(x, w, h, ac, al) {
        const lean = h * 0.42;
        [[1.02, 0.46, 0, 0.1], [0.86, 0.3, 1, 0.09], [0.74, 0.4, 0, 0.065], [0.55, 0.24, 1, 0.05], [0.36, 0.3, 0, 0.035]].forEach(([at, wide, alt, a]) => {
            const r = w * at + lean / 2, len = w * wide, c = alt ? ac.b : ac.a;
            // The fade runs square to the slanted edge.
            const n = Math.hypot(h, lean), nx = h / n, ny = lean / n, d = len * nx;
            x.fillStyle = fadeTo(x, c, r, 0, r - nx * d, -ny * d);
            x.globalAlpha = al * a;
            poly(x, [[r, 0], [r - lean, h], [r - lean - len, h], [r - len, 0]]);
        });
    },

    /** A grid of flat tiles, some double width, thinning out to the left. */
    tiles(x, w, h, ac, al) {
        const r = rng(41), s = Math.max(44, Math.min(w, h) / 8), gap = Math.max(3, s * 0.06);
        for (let row = 0, y = 0; y < h; row++, y += s) {
            for (let px = w; px > 0;) {
                const n = r() < 0.24 ? 2 : 1;
                px -= s * n;
                const f = ease(0.2, 1, (px + s) / w), show = r(), tone = r(), alt = r() < 0.35;
                if (show > f * 0.8) continue;
                x.globalAlpha = al * (0.03 + 0.13 * tone * tone) * f;
                x.fillStyle = alt ? ac.b : ac.a;
                x.fillRect(px + gap / 2, y + gap / 2, s * n - gap, s - gap);
            }
        }
    },

    /** Layered curves rising to the right. */
    dunes(x, w, h, ac, al) {
        for (let i = 0; i < 6; i++) {
            const t = i / 5, base = h * (0.34 + t * 0.5);
            const top = (px) => { const u = px / w; return base - h * (0.26 - t * 0.1) * u * u + h * 0.075 * Math.sin(u * (3.2 + t * 1.6) + i * 1.35); };
            x.beginPath(); x.moveTo(0, top(0));
            for (let px = 8; px < w + 8; px += 8) x.lineTo(px, top(px));
            x.lineTo(w, h); x.lineTo(0, h); x.closePath();
            // Flat colour: a fade this faint shows as stripes.
            x.fillStyle = i % 2 ? ac.b : ac.a; x.globalAlpha = al * 0.042;
            x.fill();
        }
    },

    /** Wide arcs around a point past the bottom-right corner. */
    orbit(x, w, h, ac, al) {
        const r = rng(8), cx = w * 0.94, cy = h * 1.02, R = Math.hypot(w, h) * 0.86;
        x.lineCap = 'butt';
        for (let i = 0; i < 17; i++) {
            const rad = R * (0.12 + i * 0.055), c = i % 3 === 1 ? ac.b : ac.a, f = 1 - i / 21;
            x.strokeStyle = c; x.lineWidth = 1; x.globalAlpha = al * 0.2 * f;
            const from = Math.PI * (0.95 + r() * 0.4), len = 0.25 + r() * 0.75;
            x.beginPath(); x.arc(cx, cy, rad, from + len, from + TAU); x.stroke();
            x.lineWidth = R * (0.008 + r() * 0.034); x.globalAlpha = al * (0.07 + r() * 0.09) * f;
            x.beginPath(); x.arc(cx, cy, rad, from, from + len); x.stroke();
        }
    },

    /** Hard-edged shafts of light from the top-right corner. */
    beams(x, w, h, ac, al) {
        const r = rng(19), ox = w * 1.03, oy = -h * 0.06, R = Math.hypot(w, h) * 1.05;
        for (let a = Math.PI * 0.5, i = 0; a < Math.PI * 1.02; i++) {
            const wide = 0.035 + r() * 0.12, reach = R * (0.6 + r() * 0.4), c = i % 2 ? ac.b : ac.a;
            const g = x.createRadialGradient(ox, oy, 0, ox, oy, reach);
            g.addColorStop(0, c); g.addColorStop(0.45, `${c}73`); g.addColorStop(1, clear(c));
            x.fillStyle = g; x.globalAlpha = al * (0.07 + r() * 0.15);
            poly(x, [[ox, oy], [ox + Math.cos(a) * R * 1.2, oy + Math.sin(a) * R * 1.2], [ox + Math.cos(a + wide) * R * 1.2, oy + Math.sin(a + wide) * R * 1.2]]);
            a += wide * (0.75 + r() * 0.8);
        }
    },

    /** Map contour lines, every fourth one heavier. */
    contour(x, w, h, ac, al) {
        const s = 8, k = 1 / Math.max(420, Math.min(w, h) * 0.8), cols = Math.ceil(w / s), rows = Math.ceil(h / s), LV = 19;
        const v = [];
        for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) v.push(field(i * s * k, j * s * k));
        const g = x.createLinearGradient(0, 0, w, 0);
        g.addColorStop(0, `${ac.a}40`); g.addColorStop(0.55, `${ac.a}a6`); g.addColorStop(1, ac.b);
        x.strokeStyle = g; x.lineCap = 'round';
        for (let l = 0; l < LV; l++) {
            const lv = -0.95 + (1.9 * l) / (LV - 1);
            x.beginPath();
            for (let j = 0; j < rows; j++) {
                for (let i = 0; i < cols; i++) {
                    const at = j * (cols + 1) + i;
                    const a = v[at] - lv, b = v[at + 1] - lv, c = v[at + cols + 2] - lv, d = v[at + cols + 1] - lv;
                    const p = [];
                    if (a * b < 0) p.push([i + a / (a - b), j]);
                    if (b * c < 0) p.push([i + 1, j + b / (b - c)]);
                    if (d * c < 0) p.push([i + d / (d - c), j + 1]);
                    if (a * d < 0) p.push([i, j + a / (a - d)]);
                    for (let q = 0; q + 1 < p.length; q += 2) { x.moveTo(p[q][0] * s, p[q][1] * s); x.lineTo(p[q + 1][0] * s, p[q + 1][1] * s); }
                }
            }
            x.lineWidth = l % 4 ? 1 : 2; x.globalAlpha = al * (l % 4 ? 0.24 : 0.32);
            x.stroke();
        }
    },

    /** A dot screen whose dots swell and shrink in waves. */
    halftone(x, w, h, ac, al) {
        const s = 15, k = 1 / Math.max(300, Math.min(w, h) * 0.75);
        for (let j = 0; j * s < h + s; j++) {
            for (let i = 0; i * s < w + s; i++) {
                const px = w - i * s - (j % 2 ? s / 2 : 0), py = j * s;
                const f = ease(0.05, 1, px / w), rad = s * 0.46 * f * ease(-0.75, 0.8, field(px * k, py * k));
                if (rad < 0.5) continue;
                x.fillStyle = field(px * k + 4, py * k) > 0.1 ? ac.b : ac.a;
                x.globalAlpha = al * (0.06 + 0.1 * f);
                x.beginPath(); x.arc(px, py, rad, 0, TAU); x.fill();
            }
        }
    },

    /** Folded-paper triangles. */
    facets(x, w, h, ac, al) {
        const r = rng(77), s = Math.max(80, Math.min(w, h) / 4.2), cols = Math.ceil(w / s) + 2, rows = Math.ceil(h / s) + 2;
        const P = [];
        for (let j = 0; j < rows; j++) P.push(Array.from({ length: cols }, (_, i) => [w - (i - 0.5) * s + (r() - 0.5) * s * 0.7, (j - 0.5) * s + (r() - 0.5) * s * 0.7]));
        const tri = (t) => {
            const f = ease(0.05, 1, (t[0][0] + t[1][0] + t[2][0]) / 3 / w), c = r() < 0.4 ? ac.b : ac.a;
            x.fillStyle = fadeTo(x, c, ...t[0], (t[1][0] + t[2][0]) / 2, (t[1][1] + t[2][1]) / 2);
            x.globalAlpha = al * (0.04 + r() * 0.17) * (0.15 + 0.85 * f);
            poly(x, t);
        };
        for (let j = 0; j + 1 < rows; j++) {
            for (let i = 0; i + 1 < cols; i++) {
                const a = P[j][i], b = P[j][i + 1], c = P[j + 1][i + 1], d = P[j + 1][i];
                if ((i + j) % 2) { tri([a, b, c]); tri([c, d, a]); } else { tri([b, c, d]); tri([d, a, b]); }
            }
        }
    },

    /** One wide ribbon of hairlines, twisting across the window. */
    current(x, w, h, ac, al) {
        const n = 70, g = x.createLinearGradient(0, 0, w, 0);
        g.addColorStop(0, `${ac.a}33`); g.addColorStop(0.5, ac.a); g.addColorStop(1, ac.b);
        x.strokeStyle = g; x.lineWidth = 1;
        for (let i = 0; i < n; i++) {
            const t = i / (n - 1) - 0.5;
            x.globalAlpha = al * (0.12 + 0.22 * (0.5 + t));
            x.beginPath();
            for (let px = 0; px <= w + 8; px += 8) {
                const u = px / w, mid = 0.66 - 0.34 * u + 0.13 * Math.sin(u * 4.4 + 0.5);
                const y = h * (mid + t * 0.62 * Math.cos(u * 4.1 - 0.5) + 0.05 * Math.sin(u * 7 + t * 5));
                if (px) x.lineTo(px, y); else x.moveTo(px, y);
            }
            x.stroke();
        }
    },

    /** Parallel diagonal bars with round ends. */
    dashes(x, w, h, ac, al) {
        const r = rng(64), lane = Math.max(20, Math.min(w, h) / 22), L = Math.hypot(w, h);
        x.save();
        x.translate(w / 2, h / 2); x.rotate(-Math.PI / 4); x.lineCap = 'round';
        for (let y = -L / 2; y < L / 2; y += lane) {
            for (let px = -L / 2 + r() * lane * 6; px < L / 2;) {
                const len = lane * (0.5 + Math.pow(r(), 2) * 13), mx = px + len / 2;
                // Back to window coordinates, for the fade to the left.
                const f = ease(0.12, 1, (w / 2 + (mx + y) * Math.SQRT1_2) / w), tone = r(), alt = r() < 0.4;
                if (r() < 0.25 + f * 0.6) {
                    x.strokeStyle = alt ? ac.b : ac.a; x.lineWidth = lane * 0.56;
                    x.globalAlpha = al * (0.03 + 0.15 * tone * tone) * f;
                    x.beginPath(); x.moveTo(px, y); x.lineTo(px + len, y); x.stroke();
                }
                px += len + lane * (1 + r() * 2.5);
            }
        }
        x.restore();
    },
};
