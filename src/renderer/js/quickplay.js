// Quickplay, rebuilt from the Zune 4.8 software (ZuneShellResources.dll: QUICKPLAY*.UIX, QUICKMIX.UIX).
//
// Two strips share the page. The quickplay strip holds the pins, welcome, new and history modules; the
// smart dj strip holds five artist mixes. One strip is forward (full size); the other is recessed:
// half size, 20% opacity (all of it lights up while any of its modules is hovered), pushed down by its
// arc distance. Clicking a recessed module swaps them, each module flying along a small arc with a
// 66 ms stagger. The forward strip pans with the mouse: the pointer's x across the window is the
// scroll position. Which strip is forward is remembered.

import { S, store, persist } from './state.js';
import { M, get, realArt, artFor } from './model.js';
import { $, $$, esc, reducedMotion } from './util.js';

// The welcome link's picture: records on a shelf, one in the theme's colour.
const SHELF = '<svg viewBox="0 0 65 65" aria-hidden="true"><g fill="none" stroke="#d6d2d7" stroke-width="3" stroke-linejoin="round"><path d="M8 54.5h49" stroke-linecap="round"/><path d="M12 13h9v37h-9zM25 20h8v30h-8z"/></g><path d="M38.5 17.5l8.2-2.4 9.6 32.4-8.2 2.4z" fill="var(--accent)"/></svg>';

// QUICKPLAYSTYLES.UIX Constants and QUICKPLAYMETHODS.UIX layout sizes (px).
const MAX = 6; // MaxPinnedItems, MaxNewItems, MaxRecentItems (and the per-type limits)
const SIZES = {
    square: { large: [150, 150], small: [84, 84] },
    standard: { large: [176, 132], small: [112, 84] },
    wide: { large: [235, 132], small: [150, 84] },
};
// QUICKPLAYMODULESTRIP.UIX Constants
const SPAN = 1122, STAGGER = 66, ARC_TIME = 100, ARC_HOP = 10, SCALE = 0.5;
const ARC = { qp: 130, dj: 210 }; // StripModel.ArcVerticalDistance (quickplay strip sets 130; default 210)
const DJ_SLOTS = 5;

// Strings from ZuneResources.dll (string table 51000-51043).
const T = {
    pins: 'pins', new: 'new', history: 'history', welcome: 'welcome', dj: 'smart dj',
    noPins: 'To add something to Quickplay, right-click it and select Pin to Quickplay.',
    noNew: "Here's where you'll see things you've added recently",
    noHistory: "Here's where you'll see things you've played recently",
    welcomeText: 'Click any item in Quickplay to dive right in.',
    toCollection: 'Go to your collection',
    addArtist: 'Add an artist',
    chooseArtist: "Start typing an artist in your collection and we'll find a relevant match.",
    change: 'Change this artist', accept: 'Accept this artist',
};

// ─── state ──────────────────────────────────────────────────────────────────

export function qpState() {
    let q = store.quickplay;
    if (!q || typeof q !== 'object') q = store.quickplay = {};
    if (!Array.isArray(q.dj)) q.dj = [];
    q.dj = Array.from({ length: DJ_SLOTS }, (_, i) => (typeof q.dj[i] === 'string' ? q.dj[i] : null));
    if (!Array.isArray(q.recent)) q.recent = [];
    if (q.front !== 'dj') q.front = 'qp';
    return q;
}
const save = () => persist('quickplay');

/**
 * First visit: Zune's artist chooser prefilled three slots with the collection's top-ranked artists,
 * skipping one whose genre matched the one before (Quickplay.UIX, PopularArtistQuery).
 */
function seedDj(q) {
    if (q.seeded) return;
    q.seeded = true;
    if (q.dj.some(Boolean) || !M.artists.length) return save();
    const plays = (a) => a.albums.reduce((t, al) => t + al.songs.reduce((u, s) => u + (store.playCounts[s.id] || 0), 0), 0);
    const ranked = M.artists.filter((a) => a.songCount).map((a) => [a, plays(a)]).sort((x, y) => y[1] - x[1] || y[0].songCount - x[0].songCount).map(([a]) => a);
    let last = null, n = 0;
    for (const a of ranked) {
        if (n === 3) break;
        if (a.genre && a.genre === last) continue;
        q.dj[n++] = a.id;
        last = a.genre;
    }
    save();
}

// ─── content (QUICKPLAYQUERIES.UIX) ─────────────────────────────────────────

const objOf = (ref) => get(ref.slice(ref.indexOf(':') + 1));
const kindOf = (ref) => ref.slice(0, ref.indexOf(':'));

/** Pins, newest first (-DateModified), at most six. */
function pinsList() {
    return store.pins.filter((r) => objOf(r)).slice(0, MAX);
}

/** Albums, videos and the newest podcast episode by date added, newest first; six in all. */
function newList() {
    const albums = M.albums.filter((a) => Number.isFinite(a.added)).sort((a, b) => b.added - a.added).slice(0, MAX).map((a) => [`album:${a.id}`, a.added]);
    const videos = M.videos.filter((v) => v.added).sort((a, b) => b.added - a.added).slice(0, MAX).map((v) => [`video:${v.id}`, v.added]);
    const eps = M.podcasts.flatMap((p) => p.eps).filter((e) => e.date).sort((a, b) => b.date - a.date).slice(0, 1).map((e) => [`episode:${e.id}`, e.date]);
    return [...albums, ...videos, ...eps].sort((a, b) => b[1] - a[1]).slice(0, MAX).map(([r]) => r);
}

/** Things played as a whole, most recent first; six in all. Older saves only know album ids. */
function historyList(q) {
    const seen = new Set(), out = [];
    const add = (r) => { if (!seen.has(r) && objOf(r)) { seen.add(r); out.push(r); } };
    q.recent.slice().sort((a, b) => b.at - a.at).forEach((x) => add(x.ref));
    store.history.forEach((id) => add(`album:${id}`));
    return out.slice(0, MAX);
}

// ─── tile layout (QUICKPLAYMETHODS.UIX CreateBalancedColumns, Column.CanAdd) ──

function shapeOf(ref) {
    const k = kindOf(ref);
    if (k === 'video') return 'wide';
    if (k === 'artist' || k === 'playlist' || k === 'genre') return 'standard';
    return 'square';
}
const ASPECT = { square: 1, standard: 4 / 3, wide: 16 / 9 };
const isSquare = (shape) => shape === 'square'; // nothing here is tall (aspect < 0.9)

/** Columns of one or two tiles; the featured column's first tile is large. */
function columns(refs, featured) {
    const cols = [];
    let col = null;
    for (const r of refs) {
        const shape = shapeOf(r);
        const canAdd = col && (col.items.length === 0 || (col.items.length < 2 && !(col.featured && isSquare(shape) && isSquare(shapeOf(col.items[0])))));
        if (!canAdd) {
            col = { items: [], featured: false };
            cols.push(col);
            if (cols.length - 1 === featured) col.featured = true;
        }
        // The wider tile goes on top.
        if (col.items.length && ASPECT[shapeOf(col.items[0])] < ASPECT[shape]) col.items.unshift(r); else col.items.push(r);
    }
    return cols;
}

// ─── tiles (QUICKPLAYTHUMBNAIL.UIX) ─────────────────────────────────────────

function labelOf(ref) {
    const o = objOf(ref), k = kindOf(ref);
    if (k === 'album') return [o.title];
    if (k === 'artist') return [o.name];
    if (k === 'genre' || k === 'playlist') return [o.name];
    if (k === 'video') return [o.title];
    if (k === 'episode') return [o.title, o.pod?.title];
    if (k === 'podcast') return [o.title];
    return [o.title || o.name || ''];
}

function art(o) {
    const real = realArt(o);
    return real ? `<img src="${esc(real)}" alt="" draggable="false" decoding="async">` : `<img src="${esc(artFor(o))}" alt="" draggable="false">`;
}

let tileIndex = 0;
function tile(ref, large) {
    const o = objOf(ref), shape = shapeOf(ref), [w, h] = SIZES[shape][large ? 'large' : 'small'];
    const [primary, secondary] = labelOf(ref);
    const kind = kindOf(ref);
    const style = kind === 'artist' ? 'artist' : kind === 'playlist' ? 'playlist' : 'caps';
    return `<div class="qt${large ? ' large' : ''}" data-ref="${esc(ref)}" data-qi="${tileIndex++}" tabindex="0" role="button" draggable="true"
      aria-label="${esc(secondary ? `${primary}, ${secondary}` : primary)}" style="--w:${w}px;--h:${h}px;--i:${tileIndex - 1}">
      <div class="qt-img">${art(o)}</div>
      <div class="qt-wash" aria-hidden="true"><i class="qt-ov"></i><i class="qt-border"></i>
        <div class="qt-labels ${style}"><span class="qt-b" data-text="${esc(primary)}"></span>${secondary ? `<span class="qt-n">${esc(secondary)}</span>` : ''}</div></div>
    </div>`;
}

// ─── modules (QUICKPLAYMODULE.UIX) ──────────────────────────────────────────

function module(id, title, refs, { featured, right = false, empty }) {
    let body;
    if (refs.length) {
        let cols = columns(refs, featured);
        if (right) cols = cols.reverse();
        body = `<div class="qm-cols">${cols.map((c) => `<div class="qm-col">${c.items.map((r, i) => tile(r, c.featured && i === 0)).join('')}</div>`).join('')}</div>`;
    } else {
        body = `<div class="qm-empty"><div class="qm-tiles"></div><p>${esc(empty)}</p></div>`;
    }
    return `<section class="qm${right ? ' right' : ''}" data-module="${id}" aria-label="${esc(title)}">
      <h2 class="qm-label">${esc(title)}</h2><div class="qm-body">${body}</div></section>`;
}

function welcome() {
    return `<section class="qm welcome" data-module="welcome" aria-label="${T.welcome}">
      <h2 class="qm-label">${T.welcome}</h2>
      <div class="qm-body"><p class="wl-text">${esc(T.welcomeText)}</p>
        <button class="wl-link" data-qpgo="collection">${SHELF}<span>${esc(T.toCollection)}</span></button></div></section>`;
}

function djModule(i, q) {
    const ar = q.dj[i] && get(q.dj[i]);
    if (!ar) {
        return `<section class="qm dj vacant" data-dj="${i}" aria-label="${esc(T.addArtist)}">
          <div class="dj-tile" tabindex="0" role="button" data-djadd="${i}">
            <div class="dj-text"><b class="dj-name">${esc(T.addArtist)}</b><span class="dj-sub">${T.dj}</span></div>
            <span class="dj-btns"><button class="zb add" data-djadd="${i}" aria-label="${esc(T.addArtist)}" title="${esc(T.addArtist)}"></button></span>
          </div></section>`;
    }
    const words = [...ar.genres.keys()].slice(0, 6);
    if (!words.length && ar.genre) words.push(ar.genre);
    const lines = (words.length ? words : [ar.name]).map((w, j) => {
        const size = [12, 16, 21, 37][(j * 7 + i * 3) % 4]; // ZegoeCaps9/12/16/28 at 96 dpi
        const dur = 14 + ((j * 5 + i * 3) % 5); // 14-18 s per pass
        return `<span class="dj-scroll${(i + j) % 2 ? ' rev' : ''}" style="--fs:${size}px;--dur:${dur}s;--delay:-${(j * 3.1 + i * 1.7) % dur}s">${esc(w)}</span>`;
    }).join('');
    const hue = [...ar.name].reduce((t, c) => (t * 31 + c.charCodeAt(0)) % 360, 7);
    return `<section class="qm dj" data-dj="${i}" data-ref="dj:${esc(ar.id)}" aria-label="${esc(`${T.dj} ${ar.name}`)}">
      <div class="dj-tile${realArt(ar) ? '' : ' noart'}" tabindex="0" role="button" data-djplay="${i}" style="--hue:${hue}">
        <div class="dj-bg">${realArt(ar) ? `<img src="${esc(realArt(ar))}" alt="" draggable="false">` : ''}<i class="dj-lights"></i><div class="dj-words">${lines}</div></div>
        <div class="dj-text"><b class="dj-name">${esc(ar.name)}</b><span class="dj-sub">${T.dj}</span></div>
        <span class="dj-btns">
          <button class="zb done" data-djdel="${i}" aria-label="Remove" title="Remove"></button>
          <button class="zb play" data-djplay="${i}" aria-label="Play Smart DJ mix" title="Play Smart DJ mix"></button>
          <button class="zb edit" data-djadd="${i}" aria-label="${esc(T.change)}" title="${esc(T.change)}"></button>
        </span>
      </div></section>`;
}

// ─── page ───────────────────────────────────────────────────────────────────

let page = null; // { el, strips: {qp, dj}, raf, target }

export function viewQuickplay(v) {
    const q = qpState();
    seedDj(q);
    tileIndex = 0;
    const pins = pinsList(), fresh = newList(), hist = historyList(q);
    const showWelcome = !store.history.length && !q.recent.length;
    const mods = [
        module('pins', T.pins, pins, { featured: 1, right: true, empty: T.noPins }),
        showWelcome ? welcome() : '',
        module('new', T.new, fresh, { featured: 0, empty: T.noNew }),
        module('history', T.history, hist, { featured: 0, empty: T.noHistory }),
    ].join('');
    const djs = Array.from({ length: DJ_SLOTS }, (_, i) => djModule(i, q)).join('');
    v.innerHTML = `<div class="qpage" id="qpage">
      <div class="qstrip" data-strip="dj"><div class="qscroll"><div class="qrow">${djs}</div></div></div>
      <div class="qstrip" data-strip="qp"><div class="qscroll"><div class="qrow">${mods}</div></div></div>
    </div>`;
    const el = $('#qpage', v);
    page = { el, strips: { qp: $('[data-strip="qp"]', el), dj: $('[data-strip="dj"]', el) }, target: { qp: 0, dj: 0.5 }, raf: 0 };
    layoutStrips(q.front, false);
    show(el);
}

/** Entrance: tiles fade in one after another (30 ms apart), labels rise 40 px into 80% opacity. */
function show(el) {
    if (reducedMotion()) { el.classList.add('shown'); return; }
    requestAnimationFrame(() => el.classList.add('shown'));
}

/**
 * Per-module transforms for a strip: forward = in place; recessed = the whole row scaled about its
 * centre and centred in the window. A recessed strip isn't scrolled (scrollLeft 0), because the
 * transforms themselves change how far it could scroll.
 */
function placements(strip, front) {
    const scroller = $('.qscroll', strip);
    const row = $('.qrow', strip);
    const mods = $$('.qrow > .qm', strip);
    const sw = scroller.clientWidth, mid = row.offsetWidth / 2;
    const out = [];
    for (const m of mods) {
        const c = m.offsetLeft + m.offsetWidth / 2;
        const dx = front ? 0 : sw / 2 + (c - mid) * SCALE - c;
        const dy = front ? 0 : ARC[strip.dataset.strip];
        out.push({ m, dx, dy, s: front ? 1 : SCALE });
    }
    return out;
}

function layoutStrips(front, animate) {
    if (!page) return;
    for (const key of ['qp', 'dj']) {
        const strip = page.strips[key], isFront = key === front;
        strip.classList.toggle('fwd', isFront);
        strip.classList.toggle('rec', !isFront);
        strip.setAttribute('aria-hidden', isFront ? 'false' : 'true');
        $$('[tabindex],button', strip).forEach((b) => { b.tabIndex = isFront ? 0 : -1; });
        const sc = $('.qscroll', strip);
        const shift = isFront ? 0 : sc.scrollLeft; // un-scrolling moves the row right by this much
        if (!isFront) sc.scrollLeft = 0;
        placements(strip, isFront).forEach(({ m, dx, dy, s }, i) => {
            const to = `translate(${dx}px, ${dy}px) scale(${s})`;
            if (!animate || reducedMotion()) {
                m.getAnimations().forEach((a) => a.cancel());
                m.style.transform = to;
                return;
            }
            const was = getComputedStyle(m).transform;
            const fm = new DOMMatrix(was && was !== 'none' ? was : undefined);
            fm.m41 -= shift;
            const from = fm.toString();
            // A short hop the other way first (ArcStationaryPoint), then along to the final place.
            const hop = isFront ? ARC_HOP : -ARC_HOP;
            const [fx, fy] = matrixXY(from);
            const delay = i * STAGGER;
            const a = m.animate([
                { transform: from, offset: 0 },
                { transform: `translate(${fx + (dx - fx) * 0.02}px, ${fy + hop}px) scale(${matrixScale(from)})`, offset: ARC_TIME / SPAN },
                { transform: to, offset: 1 },
            ], { duration: SPAN, delay, easing: 'cubic-bezier(.35,0,.15,1)', fill: 'backwards' });
            m.style.transform = to;
            a.onfinish = () => a.cancel();
        });
    }
    if (!page.raf) page.raf = requestAnimationFrame(step);
}

function matrixXY(t) {
    const m = t && t !== 'none' ? new DOMMatrixReadOnly(t) : new DOMMatrixReadOnly();
    return [m.m41, m.m42];
}
function matrixScale(t) {
    const m = t && t !== 'none' ? new DOMMatrixReadOnly(t) : new DOMMatrixReadOnly();
    return Math.hypot(m.m11, m.m12) || 1;
}

/** Brings a strip forward (a click on a recessed module). */
function swapTo(front) {
    const q = qpState();
    if (q.front === front) return;
    q.front = front;
    save();
    closeChooser();
    page.el.classList.remove('hovering-rec');
    layoutStrips(front, true);
}

// The forward strip follows the pointer: x across the window is the scroll position (0 = start).
function pan(e) {
    if (!page || !page.el.isConnected || !$('#menu').hidden || chooser) return;
    const q = qpState();
    page.target[q.front] = Math.min(1, Math.max(0, e.clientX / innerWidth));
    if (!page.raf) page.raf = requestAnimationFrame(step);
}
function step() {
    page.raf = 0;
    if (!page.el.isConnected) return;
    let moving = false;
    for (const key of ['qp', 'dj']) {
        if (key !== qpState().front) continue;
        const sc = $('.qscroll', page.strips[key]);
        const max = sc.scrollWidth - sc.clientWidth;
        if (max <= 0) continue;
        const want = page.target[key] * max, d = want - sc.scrollLeft;
        if (Math.abs(d) < 0.5) continue;
        sc.scrollLeft += reducedMotion() ? d : d * 0.08;
        moving = true;
    }
    if (moving) page.raf = requestAnimationFrame(step);
}

// ─── hover label: StaggeredBrokenUpText (3-5 letter chunks, 33 ms apart) ────

function chunks(text) {
    const out = [];
    let i = 0, n = 0;
    while (i < text.length) {
        const len = 3 + ((n * 7 + text.length) % 3); // 3..5
        out.push(text.slice(i, i + len));
        i += len; n++;
    }
    return out;
}
function typeLabel(t) {
    const b = $('.qt-b', t);
    if (!b) return;
    b.innerHTML = chunks(b.dataset.text).map((c, i) => `<span style="animation-delay:${i * 33}ms">${esc(c)}</span>`).join('');
}

// ─── smart dj artist chooser (QuickMixStepChooseArtist / ConfirmArtist) ────

let chooser = null;

function closeChooser() {
    if (!chooser) return;
    chooser.el.remove();
    chooser = null;
}

function bestMatch(text) {
    const t = text.trim().toLowerCase();
    if (!t) return null;
    const list = M.artists.filter((a) => a.songCount);
    return list.find((a) => a.name.toLowerCase().startsWith(t))
        || list.find((a) => a.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(t)))
        || list.find((a) => a.name.toLowerCase().includes(t)) || null;
}

function openChooser(slot) {
    closeChooser();
    const mod = $(`[data-dj="${slot}"]`, page.el);
    if (!mod) return;
    const r = $('.dj-tile', mod).getBoundingClientRect();
    const el = document.createElement('div');
    el.className = 'dj-chooser';
    el.innerHTML = `<div class="dj-ch-top"><input type="text" spellcheck="false" autocomplete="off" aria-label="Artist"><div class="dj-ch-match" aria-live="polite"></div></div>
      <p class="dj-ch-help">${esc(T.chooseArtist)}</p>
      <div class="dj-ch-btns"><button class="zb back" data-chback aria-label="Back" title="Back"></button><button class="zb done" data-chdone aria-label="${esc(T.accept)}" title="${esc(T.accept)}" disabled></button></div>`;
    document.body.append(el);
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
    el.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, r.top + r.height / 2 - h / 2))}px`;
    chooser = { el, slot, match: null };
    const input = $('input', el);
    input.addEventListener('input', () => {
        chooser.match = bestMatch(input.value);
        $('.dj-ch-match', el).textContent = chooser.match ? chooser.match.name : '';
        $('[data-chdone]', el).disabled = !chooser.match;
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && chooser.match) { e.preventDefault(); acceptChoice(); }
        if (e.key === 'Escape' || (e.key === 'Backspace' && !input.value)) { e.preventDefault(); e.stopPropagation(); closeChooser(); }
    });
    el.addEventListener('click', (e) => {
        if (e.target.closest('[data-chback]')) closeChooser();
        else if (e.target.closest('[data-chdone]')) acceptChoice();
    });
    input.focus();
}

function acceptChoice() {
    if (!chooser?.match) return;
    const q = qpState();
    q.dj[chooser.slot] = chooser.match.id;
    save();
    closeChooser();
    rerender();
}

function rerender() {
    const v = $('#view');
    if (S.pivot === 'quickplay' && v) { viewQuickplay(v); page?.el.classList.add('shown', 'instant'); }
}

// ─── events ─────────────────────────────────────────────────────────────────

/**
 * Click handling for the page. Returns true when it handled the click. play(ref) plays a tile and
 * opens now playing; dj(artist) starts a smart dj mix; goCollection() opens the collection.
 */
export function quickplayClick(e, { play, dj, goCollection }) {
    if (!page || !page.el.contains(e.target)) {
        if (chooser && !chooser.el.contains(e.target)) closeChooser();
        return false;
    }
    const t = e.target;
    const q = qpState();
    const strip = t.closest('.qstrip');
    if (strip && strip.classList.contains('rec')) { swapTo(strip.dataset.strip); return true; }
    let el;
    if ((el = t.closest('[data-qpgo]'))) { goCollection(); return true; }
    if ((el = t.closest('[data-djdel]'))) { q.dj[Number(el.dataset.djdel)] = null; save(); rerender(); return true; }
    if ((el = t.closest('[data-djadd]'))) { openChooser(Number(el.dataset.djadd)); return true; }
    if ((el = t.closest('[data-djplay]'))) { const ar = get(q.dj[Number(el.dataset.djplay)]); if (ar) dj(ar); return true; }
    if ((el = t.closest('.qt[data-ref]'))) { play(el.dataset.ref); return true; }
    closeChooser();
    return false;
}

/** Delete on a focused pin removes it (QuickplayLeftalignedModule DeleteKey). */
export function quickplayKey(e) {
    if (!page || !page.el.contains(e.target)) return false;
    const t = e.target;
    if (e.key === 'Enter' && t.matches('.qt, .dj-tile')) { t.click(); return true; }
    if (e.key === 'Delete' && t.matches('.qt') && t.closest('[data-module="pins"]')) {
        removePin(t.dataset.ref);
        return true;
    }
    return false;
}

export function removePin(ref) {
    store.pins = store.pins.filter((p) => p !== ref);
    persist('pins');
    rerender();
}

document.addEventListener('mousemove', pan, { passive: true });
document.addEventListener('mouseover', (e) => {
    if (!page || !page.el.isConnected) return;
    const t = e.target.closest?.('.qt');
    if (t !== page.hover) {
        page.hover = t;
        if (t && t.closest('.qstrip.fwd')) typeLabel(t);
    }
    const back = e.target.closest?.('.qstrip.rec');
    page.el.classList.toggle('hovering-rec', Boolean(back));
});
document.addEventListener('focusin', (e) => {
    const t = e.target.closest?.('.qt');
    if (t && page?.el.contains(t)) { typeLabel(t); t.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
});
document.addEventListener('wheel', (e) => {
    if (!page || !page.el.contains(e.target)) return;
    const q = qpState();
    const sc = $('.qscroll', page.strips[q.front]);
    const max = sc.scrollWidth - sc.clientWidth;
    if (max <= 0) return;
    page.target[q.front] = Math.min(1, Math.max(0, (sc.scrollLeft + (e.deltaY || e.deltaX)) / max));
    if (!page.raf) page.raf = requestAnimationFrame(step);
}, { passive: true });
addEventListener('resize', () => { if (page?.el.isConnected) layoutStrips(qpState().front, false); });

