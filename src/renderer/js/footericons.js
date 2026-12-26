// The bottom bar's disc and playlist icons, drawn here as SVG (devices are in phoneart.js).
// Both are 45x49 pictures; app.css trims the box to the glyph, which stands on y = 41.

const LOOK = { default: .75, hover: 1, click: .55, drag: 1, sync: .75 }; // the disc's opacity per state

function disc(full, dark, state) {
    const [ink, paper] = dark ? ['#f5f3f5', '#151315'] : ['#151315', '#fbfafb'];
    const cut = full ? paper : ink;
    return `<g opacity="${LOOK[state]}"><circle cx="23" cy="24" r="16.2" fill="${full ? ink : 'none'}" stroke="${ink}" stroke-width="1.6"/>
        <path d="M23 12.5A11.5 11.5 0 0 1 34.5 24M23 35.5A11.5 11.5 0 0 1 11.5 24" fill="none" stroke="${cut}" stroke-width="1.4" stroke-linecap="round" opacity=".6"/>
        <circle cx="23" cy="24" r="4.2" fill="${full ? paper : 'none'}" stroke="${cut}" stroke-width="1.4"/></g>`;
}

// The page's colours: [body, sheen, lines] when full, the outline's opacity when empty.
const PAGE = {
    default: { full: ['#252525', '#444', '#a8a8a8'], empty: [.4, .6] },
    hover: { full: ['#000', '#252525', '#fff'], fullDark: ['#151315', '#333', '#fff'], empty: [1, 1] },
    click: { full: ['#444', '#5f5f5f', '#b4b4b4'], empty: [.3, .45] },
};
PAGE.drag = PAGE.hover;
PAGE.sync = PAGE.default;

/** A page with a folded corner and a bulleted list. Whole pixels throughout, so it stays sharp at 1:1. */
function playlist(full, dark, state) {
    const look = PAGE[state];
    const outline = 'M10.5 7.5h18l7 7v26h-25z';
    const fold = 'M28.5 7.5v7h7';
    const list = 'M14 20h2v2h-2zM18 20h13v2H18zM14 24h2v2h-2zM18 24h15v2H18zM14 28h2v2h-2zM18 28h11v2H18z';
    if (!full) {
        const ink = dark ? '#fff' : '#000';
        return `<g opacity="${look.empty[dark ? 1 : 0]}"><path d="${outline}${fold}" fill="none" stroke="${ink}"/><path d="${list}" fill="${ink}"/></g>`;
    }
    const [body, sheen, lines] = (dark && look.fullDark) || look.full;
    return `<path d="M10 7h18l8 8v26H10z" fill="${body}"/>
        <path d="M10 10V7h18v8h8v22z" fill="${sheen}"/>
        <path d="${dark ? outline : ''}${fold}" fill="none" stroke="${lines}"/>
        <path d="${list}" fill="${lines}"/>`;
}

const GLYPHS = { disc, playlist };
const cache = new Map();

/** A CSS url() for 'disc' or 'playlist'. full: it has something in it; state: a key of LOOK. */
export function footerIcon({ name, full, state, dark }) {
    const key = [name, full, state, dark].join();
    if (!cache.has(key)) {
        // While something is dragged over it, the icon grows about the middle of its glyph.
        const grow = state === 'drag' ? ' transform="translate(23 24) scale(1.12) translate(-23 -24)"' : '';
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="45" height="49" viewBox="0 0 45 49"><g${grow}>${GLYPHS[name](full, dark, state)}</g></svg>`;
        cache.set(key, `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
    }
    return cache.get(key);
}

/** Sets --z-<state> and --z-<state>-dark on a bottom bar button. */
export function drawFooterIcon(el, name, full) {
    for (const state of Object.keys(LOOK)) {
        el.style.setProperty(`--z-${state}`, footerIcon({ name, full, state, dark: false }));
        el.style.setProperty(`--z-${state}-dark`, footerIcon({ name, full, state, dark: true }));
    }
}
