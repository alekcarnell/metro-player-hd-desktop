// The device pictures: a phone drawn from the measurements it sends (Screen.kt in the Android app),
// its screen blank, or showing the running sync. No bitmaps, so it's sharp at any size.
//
// screen: { w, h, mm, corner, cutout: { x, y, w, h } | null } — pixels held upright, except mm, the
// screen's width in millimetres. Android doesn't report the frame around the screen: FRAME_MM for all.
import { esc } from './util.js';

const FRAME_MM = 3.2;
const BODY_H = 322; // with the reflection, as tall as Zune's own 337px device pictures
const FLOOR = 15;
const PHONE = { w: 1080, h: 2340, mm: 65, corner: 90, cutout: null }; // a phone that hasn't sent its measurements
const PLAYER = { w: 480, h: 800, mm: 48, corner: 0, cutout: null }; // a music player

const n = (x) => Math.round(x * 100) / 100;
const box = (x, y, w, h, r, more = '') => `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(r)}" ${more}/>`;

/** The device's measurements in drawn units. */
export function shape(kind, screen) {
    const s = kind === 'phone' ? { ...PHONE, ...screen } : PLAYER;
    const mm = s.mm / s.w; // per screen pixel
    const k = BODY_H / (s.h * mm + FRAME_MM * 2);
    const px = mm * k, b = FRAME_MM * k;
    const sw = s.w * px, sh = s.h * px, sr = Math.min(s.corner * px, sw / 2);
    const c = s.cutout;
    return {
        bw: sw + b * 2, b, sw, sh, sr, br: Math.max(sr + b, 4),
        // A notch joins the top edge, so it's drawn from above it: only its bottom corners are round.
        cut: c && { x: c.x * px, y: c.y > 0 ? c.y * px : -c.h * px, w: c.w * px, h: c.y > 0 ? c.h * px : c.h * px * 2 },
        dp: sw / 411, // the phone app is laid out in dp, and most phones are about 411 wide
    };
}

const text = (x, y, size, s, more = '') => `<text x="${n(x)}" y="${n(y)}" font-size="${n(size)}" ${more}>${esc(s)}</text>`;
const cover = (href, x, y, size, more = '') => `<image href="${esc(href)}" x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" preserveAspectRatio="xMidYMid slice" ${more}/>`;

const syncText = (s) => `${s.done} of ${s.total}`;
const syncPart = (s) => (s.total ? Math.min(1, s.done / s.total) : 0);

/** What's being copied: its cover across the screen, then how far along. */
function syncScreen({ dp, sw, sh }, s) {
    const top = (sh - sw) * 0.36, m = 20 * dp, y = top + sw + 92 * dp, w = sw - m * 2;
    return `${text(m, top - 22 * dp, 54 * dp, 'syncing', `letter-spacing="${n(-1.35 * dp)}"`)}
      ${box(0, top, sw, sw, 0, 'fill="#1a181b"')}${cover(s.art || '', 0, top, sw, 'data-sync="art"')}
      ${text(m, top + sw + 62 * dp, 40 * dp, syncText(s), 'data-sync="text"')}
      ${box(m, y, w, 6 * dp, 0, 'fill="#3b383d"')}
      <g transform="translate(${n(m)} 0)"><rect data-sync="bar" y="${n(y)}" width="${n(w)}" height="${n(6 * dp)}" style="fill:var(--accent)" transform="scale(${n(syncPart(s))} 1)"/></g>`;
}

/**
 * The large picture on the device page.
 * @param {{ kind: 'phone' | 'device', screen?: object, live: boolean, sync?: { done: number, total: number, art: string } | null }} d
 */
export function devicePicture({ kind, screen, live, sync = null }) {
    const g = shape(kind, screen), { bw, b, br, sw, sh, sr, cut } = g;
    const W = Math.ceil(bw) + 4, H = BODY_H + FLOOR;
    const svg = (body, more = '') => `<svg class="dev-pic" viewBox="-2 0 ${W} ${H}" style="width:${W}px" aria-hidden="true"${more}>${body}</svg>`;
    const inScreen = (body, more = '') => `<g transform="translate(${n(b)} ${n(b)})" clip-path="url(#dpScreen)" ${more}>${body}</g>`;
    const clip = `<clipPath id="dpScreen">${box(0, 0, sw, sh, sr)}</clipPath>`;
    const hole = (more) => (cut ? box(cut.x, cut.y, cut.w, cut.h, Math.min(cut.w, cut.h / (cut.y < 0 ? 2 : 1)) / 2, more) : '');
    if (!live) {
        return svg(`<defs>${clip}</defs><g class="dev-line">${box(.5, .5, bw - 1, BODY_H - 1, br - .5)}${box(b, b, sw, sh, sr)}${inScreen(hole(''))}</g>`);
    }
    const fade = (id, stops, more = 'x2="0" y2="1"') => `<linearGradient id="${id}" ${more}>${stops.map(([at, c, o = 1]) => `<stop offset="${at}" stop-color="${c}" stop-opacity="${o}"/>`).join('')}</linearGradient>`;
    const floor = `x="-2" y="${BODY_H}" width="${W}" height="${FLOOR + 20}"`; // ends below the picture, so its edge never shows
    const key = (y, h) => box(bw - .6, BODY_H * y, 1.8, BODY_H * h, .8, 'fill="#56636a"');
    return svg(`<defs>${clip}
        ${fade('dpBody', [[0, '#2b3338'], [.12, '#11161a'], [.85, '#0c1013'], [1, '#28343a']])}
        ${fade('dpRim', [[0, '#aab6bc'], [.2, '#4c585e'], [.8, '#3a464c'], [1, '#7d8b92']])}
        ${fade('dpGlass', [[0, '#fff', .2], [1, '#fff', .03]])}
        ${fade('dpFloor', [[0, '#fff', .38], [1, '#fff', 0]], `gradientUnits="userSpaceOnUse" x1="0" y1="${BODY_H}" x2="0" y2="${H - 2}"`)}
        <mask id="dpMask" maskUnits="userSpaceOnUse" ${floor}><rect ${floor} fill="url(#dpFloor)"/></mask></defs>
      <g id="dpAll" stroke="none">${key(.24, .07)}${key(.36, .13)}
        ${box(0, 0, bw, BODY_H, br, 'fill="url(#dpBody)"')}${box(.5, .5, bw - 1, BODY_H - 1, br - .5, 'fill="none" stroke="url(#dpRim)"')}
        ${inScreen(`${box(0, 0, sw, sh, 0, 'fill="#000"')}${sync ? syncScreen(g, sync) : ''}
          <path d="M${n(sw * .42)} 0H${n(sw)}V${n(sh * .62)}z" fill="url(#dpGlass)"/>${hole('fill="#05070a" stroke="#20282d" stroke-width=".6"')}`, 'class="dev-screen"')}</g>
      <g mask="url(#dpMask)"><use href="#dpAll" transform="matrix(1 0 0 -1 0 ${BODY_H * 2})"/></g>`, sync ? ' data-syncing' : '');
}

/** Moves a syncing picture on without redrawing it. False when it isn't showing a sync. */
export function moveSync(pic, sync) {
    if (!sync || !pic?.hasAttribute('data-syncing')) return false;
    const part = (k) => pic.querySelector(`[data-sync="${k}"]`);
    part('text').textContent = syncText(sync);
    part('bar').setAttribute('transform', `scale(${n(syncPart(sync))} 1)`);
    if (sync.art && part('art').getAttribute('href') !== sync.art) part('art').setAttribute('href', sync.art);
    return true;
}

/**
 * The bottom bar's icon for a state, as a CSS url(). Like Zune's: quiet at rest, full strength under
 * the pointer, faded when pressed, and a pixel bigger all round while dragged over or syncing.
 */
const icons = new Map();
export function deviceIcon({ kind, live, state, dark }) {
    const key = [kind, live, state, dark].join();
    if (icons.has(key)) return icons.get(key);
    const big = state === 'drag' || (state === 'sync' && live);
    const alpha = { hover: 1, drag: 1, click: .6 }[state] ?? (big ? 1 : .8);
    const line = dark ? '#b9c1c5' : '#4f575b', r = kind === 'phone' ? 2.6 : 1;
    const dot = kind === 'phone' ? `<circle cx="8.5" cy="4.2" r=".9" fill="${live ? '#48545a' : line}"/>` : '';
    const body = live
        ? `<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#48545a"/><stop offset="1" stop-color="#0d1114"/></linearGradient></defs>${box(.5, .5, 16, 34, r, `fill="url(#g)" stroke="${dark ? '#7d8a90' : '#20282c'}"`)}${box(2, 2, 13, 31, r / 2, 'fill="#000"')}<path d="M8 2h7V20z" fill="#fff" fill-opacity=".22"/>${dot}`
        : `${box(.5, .5, 16, 34, r, `fill="none" stroke="${line}"`)}${dot}`;
    const [w, h] = big ? [19, 37] : [17, 35];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 17 35" preserveAspectRatio="none"><g opacity="${alpha}">${body}</g></svg>`;
    const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    icons.set(key, url);
    return url;
}
