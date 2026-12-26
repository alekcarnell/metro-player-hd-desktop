// Zune 4.8 transport controls (TRANSPORTCONTROLS.UIX), redrawn as SVG from the Transport.*.png
// bitmaps in ZuneShellResources.dll. Each icon keeps its bitmap's pixel grid as the viewBox, so at
// --ui-scale 1 it lands on the same pixels; CSS colours the ring and glyph for each state (app.css,
// "transport").

const svg = (w, h, body) => `<svg class="zi" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">${body}</svg>`;

// Round buttons: 35px play/pause, 25px back/forward.
const big = (glyph) => svg(35, 35, `<circle class="ring" cx="17.5" cy="18.5" r="15.5" stroke-width="2"/><g class="glyph">${glyph}</g>`);
const small = (glyph) => svg(25, 25, `<circle class="ring" cx="12.5" cy="12.5" r="10.75" stroke-width="1.5"/><g class="glyph">${glyph}</g>`);

// Speaker shared by the two mute states (19x16).
const SPEAKER = '<path d="M2 5h3.2l3.1-3v12l-3.1-3H2z"/>';

// The now playing level meter (18x17): five 2px bars on a 15px baseline. Top of each bar per frame
// (Icon.NowPlaying.Frame01-10); IDLE is the still Icon.NowPlaying.Enter picture.
export const EQ_FRAMES = [
    [11, 6, 8, 6, 9], [10, 6, 9, 5, 8], [10, 7, 9, 4, 8], [10, 8, 10, 3, 9], [9, 8, 9, 3, 9],
    [9, 9, 8, 4, 10], [9, 8, 8, 4, 10], [10, 7, 7, 5, 10], [10, 6, 7, 5, 10], [11, 6, 7, 6, 9],
];
const IDLE = [11, 6, 7, 2, 10];
const EQ_X = [2, 5, 8, 11, 14];
export const eqBars = (tops) => tops.map((t, i) => `<rect x="${EQ_X[i]}" y="${t}" width="2" height="${15 - t}"/>`).join('');

export const ZI = {
    play: big('<path d="M15 12v13l8.6-6.5z"/>'),
    pause: big('<rect x="12" y="12" width="4" height="13"/><rect x="19" y="12" width="4" height="13"/>'),
    back: small('<path d="M11.4 9.2v6.6l-4.2-3.3zM16.9 9.2v6.6l-4.9-3.3z"/>'),
    forward: small('<path d="M13.6 9.2v6.6l4.2-3.3zM8.1 9.2v6.6l4.9-3.3z"/>'),
    shuffle: svg(23, 23, '<g class="glyph"><path d="M6 9.4l2.5-3.8 2.5 3.8zM12 9.4l2.5-3.8 2.5 3.8z"/>'
        + '<path d="M8.5 9v2.4c0 1.6 1.2 2.4 3 3.1 1.8.7 3.2 1.3 4 2.3M14.5 9v2.4c0 1.6-1.2 2.4-3 3.1-1.8.7-3.2 1.3-4 2.3" class="s" stroke-width="1.9"/></g>'),
    repeat: svg(23, 23, '<g class="glyph"><path d="M6.8 5.8h5l-5 4.9z"/><path d="M13.4 8a4 4 0 1 1-5.9 2.2" class="s" stroke-width="2"/></g>'),
    list: svg(23, 23, '<g class="glyph"><rect x="5" y="7" width="2" height="2"/><rect x="8" y="7" width="9" height="2"/><rect x="5" y="11" width="2" height="2"/><rect x="8" y="11" width="10" height="2"/><rect x="5" y="15" width="2" height="2"/><rect x="8" y="15" width="9" height="2"/></g>'),
    sound: svg(19, 16, `<g class="glyph">${SPEAKER}<path d="M10.6 4.6a4.6 4.6 0 0 1 0 6.8M13.4 2.4a7.8 7.8 0 0 1 0 11.2" class="s" stroke-width="1.2"/></g>`),
    muted: svg(19, 16, `<g class="glyph">${SPEAKER}<path d="M10.5 5.5l6.5 6.2M17 5.5l-6.5 6.2" class="s" stroke-width="1.3"/></g>`),
    fullscreen: svg(23, 23, '<g class="glyph s" stroke-width="1"><path d="M5.5 8.5v-2h2.5M15 6.5h2.5v2M5.5 13.5v2h2.5M15 15.5h2.5v-2"/><rect x="7.5" y="8.5" width="8" height="5"/></g>'),
    unfullscreen: svg(23, 23, '<g class="glyph s" stroke-width="1"><path d="M4.5 6.5h2v-2M16.5 4.5v2h2M4.5 16.5h2v2M16.5 18.5v-2h2"/><rect x="7.5" y="8.5" width="8" height="5"/></g>'),
    close: svg(23, 23, '<path class="glyph s" d="M7 7l9 9M16 7l-9 9" stroke-width="2.4"/>'),
    eq: svg(18, 17, `<g class="glyph">${eqBars(IDLE)}</g>`),
};

/** "VOLUME 07" (Zune's "VOLUME {0:00}"), or "MUTED". */
export const volumeLabel = (v, muted) => (muted ? 'MUTED' : `VOLUME ${String(Math.round(v)).padStart(2, '0')}`);
