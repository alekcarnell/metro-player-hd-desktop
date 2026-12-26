// Background art: the corner styles below, and the full-window ones in wallpapers.js. Every corner style puts its
// weight in the top-right corner; edgeFade() then fades it to nothing well before
// the canvas's left and bottom edges, so the art never ends in a visible line.
import { rng } from './util.js';
import { WALLPAPERS } from './wallpapers.js';

export const ARTS = [['ribbons', 'ribbons'], ['lace', 'lace'],
    ...Object.keys(WALLPAPERS).filter((k) => k !== 'lace').map((k) => [k, k])];

/** True for art that fills the window, false for art in the top-right corner. */
export const fillsWindow = (kind) => Object.hasOwn(WALLPAPERS, kind);

/** Draws `kind` into a w×h area of context x (already scaled for the screen). ac = {a, b} colours, al = strength.
 *  Full-window art is painted on bg, the window colour: faint gradients on a clear canvas come out in bands. */
export function drawArt(x, w, h, kind, ac, al, bg) {
    x.clearRect(0, 0, w, h);
    if (fillsWindow(kind)) {
        x.fillStyle = bg; x.fillRect(0, 0, w, h);
        x.save(); WALLPAPERS[kind](x, w, h, ac, al); x.restore();
        return;
    }
    (STYLES[kind] || STYLES.ribbons)(x, w, h, ac, al);
    edgeFade(x, w, h);
}

/** Small preview of a style for the settings swatch, drawn on the window background. */
export function paintPreview(c, kind, ac, bg) {
    const d = Math.min(2, devicePixelRatio || 1);
    const pw = c.clientWidth || 96, ph = c.clientHeight || 56;
    c.width = Math.round(pw * d); c.height = Math.round(ph * d);
    const x = c.getContext('2d');
    // The preview shows a 3x larger window (or its corner), with the art made stronger so it reads at this size.
    const s = 1 / 3;
    x.setTransform(d * s, 0, 0, d * s, 0, 0);
    const art = document.createElement('canvas');
    art.width = Math.round(pw * 3 * d); art.height = Math.round(ph * 3 * d);
    const ax = art.getContext('2d');
    ax.setTransform(d, 0, 0, d, 0, 0);
    drawArt(ax, pw * 3, ph * 3, kind, ac, 2.2, bg);
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.fillStyle = bg; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(art, 0, 0, c.width, c.height);
}

// ─── the fade ───────────────────────────────────────────────────────────────

/** Smoothstep stops from opaque to clear between t0 and t1 along a gradient. */
function fadeStops(g, t0, t1, clearAtStart) {
    for (let i = 0; i <= 10; i++) {
        const u = i / 10, s = u * u * (3 - 2 * u);
        const a = clearAtStart ? s : 1 - s;
        g.addColorStop(t0 + (t1 - t0) * u, `rgba(0,0,0,${a.toFixed(3)})`);
    }
}

function edgeFade(x, w, h) {
    x.save();
    x.globalCompositeOperation = 'destination-in';
    let g = x.createLinearGradient(0, 0, w, 0); // clear on the left, full from 70% across
    fadeStops(g, 0, 0.7, true);
    g.addColorStop(1, '#000');
    x.fillStyle = g; x.fillRect(0, 0, w, h);
    g = x.createLinearGradient(0, 0, 0, h); // full at the top, clear at the bottom
    g.addColorStop(0, '#000');
    fadeStops(g, 0.3, 1, false);
    x.fillStyle = g; x.fillRect(0, 0, w, h);
    x.restore();
}

// ─── styles ─────────────────────────────────────────────────────────────────

const STYLES = {
    /** Sweeping strands from the corner (the original art). */
    ribbons(x, w, h, ac, al) {
        x.save();
        // Drawn as if anchored bottom-left, then turned 180° so it sits in the top-right corner.
        x.translate(w, h); x.scale(-1, -1);
        const r = rng(11);
        for (let k = 0; k < 3; k++) {
            x.globalAlpha = al * 0.07; x.fillStyle = k % 2 ? ac.b : ac.a;
            x.beginPath(); x.moveTo(0, h);
            x.bezierCurveTo(w * 0.22, h * (0.25 + k * 0.15), w * 0.5, h * (1.1 - k * 0.1), w, h * (0.72 + k * 0.1));
            x.lineTo(w, h); x.closePath(); x.fill();
        }
        for (let i = 0; i < 64; i++) {
            const t = i / 63;
            const g = x.createLinearGradient(0, h, w * 0.9, h * 0.2);
            g.addColorStop(0, ac.a); g.addColorStop(0.55, ac.b); g.addColorStop(1, ac.a);
            x.strokeStyle = g; x.lineWidth = 0.6 + r() * 2.2;
            x.globalAlpha = al * (0.06 + 0.36 * Math.pow(Math.sin(t * Math.PI), 3)) * (0.5 + r() * 0.5);
            x.beginPath(); x.moveTo(-10, h * (1.05 - t * 0.28));
            x.bezierCurveTo(w * (0.18 + 0.08 * Math.sin(t * 3)), h * (0.12 + t * 0.55 + 0.1 * Math.sin(t * 5)), w * (0.42 + 0.06 * Math.cos(t * 7)), h * (1 + 0.2 * Math.cos(t * 4)), w + 10, h * (0.55 + t * 0.5));
            x.stroke();
        }
        x.restore();
    },
};
