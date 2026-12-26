// The bottom bar's disc and playlist icons, drawn here as SVG (devices are in phoneart.js).
// Both are 45x49 pictures; app.css trims the box to the glyph, which stands on y = 41.

const LOOK = { default: .75, hover: 1, click: .55, drag: 1, sync: .75 }; // opacity per state

function disc(full, ink, paper) {
    const cut = full ? paper : ink;
    return `<circle cx="23" cy="24" r="16.2" fill="${full ? ink : 'none'}" stroke="${ink}" stroke-width="1.6"/>
        <path d="M23 12.5A11.5 11.5 0 0 1 34.5 24M23 35.5A11.5 11.5 0 0 1 11.5 24" fill="none" stroke="${cut}" stroke-width="1.4" stroke-linecap="round" opacity=".6"/>
        <circle cx="23" cy="24" r="4.2" fill="${full ? paper : 'none'}" stroke="${cut}" stroke-width="1.4"/>`;
}

function playlist(full, ink, paper) {
    const cut = full ? paper : ink;
    return `<rect x="8.8" y="11.8" width="28.4" height="28.4" rx="2" fill="${full ? ink : 'none'}" stroke="${ink}" stroke-width="1.6"/>
        <path d="M14 18.5h18M14 24.5h9M14 30.5h7" stroke="${cut}" stroke-width="2" stroke-linecap="round"/>
        <path d="M28.6 33V24.2l4 1.6" fill="none" stroke="${cut}" stroke-width="1.7" stroke-linejoin="round"/>
        <ellipse cx="26.6" cy="33.2" rx="2.6" ry="2.1" fill="${cut}"/>`;
}

const GLYPHS = { disc, playlist };
const cache = new Map();

/** A CSS url() for 'disc' or 'playlist'. full: it has something in it; state: a key of LOOK. */
export function footerIcon({ name, full, state, dark }) {
    const key = [name, full, state, dark].join();
    if (!cache.has(key)) {
        const [ink, paper] = dark ? ['#f5f3f5', '#151315'] : ['#151315', '#fbfafb'];
        // While something is dragged over it, the icon grows about the middle of its glyph.
        const grow = state === 'drag' ? ' transform="translate(23 24) scale(1.12) translate(-23 -24)"' : '';
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="45" height="49" viewBox="0 0 45 49"><g opacity="${LOOK[state]}"${grow}>${GLYPHS[name](full, ink, paper)}</g></svg>`;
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
