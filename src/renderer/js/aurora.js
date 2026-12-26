// The aurora along the bottom of the window: a row of glowing, pointed hot
// spots, one per frequency band (bass in the middle, highs toward both
// edges), each rising and fading with its band like a multiband level meter.
// Spikes fade from a bright base to a transparent tip and get a light CSS
// blur, so they stay soft. It only exists while music plays: it fades in on
// play and out on pause.
import { P, cur, getAnalyser, on } from './player.js';
import { S } from './state.js';
import { reducedMotion } from './util.js';

const HALF = 20;            // bands per side; mirrored, so 40 across the window
const BANDS = HALF * 2;
const BASE = 0.22;          // resting height of every band while anything plays
const FADE_MS = 900;       // keep drawing this long after pausing, while it fades out
const level = new Float32Array(BANDS);
const vel = new Float32Array(BANDS);  // each peak moves on a spring, so it rises, overshoots and falls back
// Each peak has its own reach, so neighbours never line up into an even row (fixed per band, not random per frame).
const REACH = Float32Array.from({ length: BANDS }, (_, i) => { const s = Math.sin(i * 12.9898 + 4.1) * 43758.5453; return 0.6 + 0.8 * (s - Math.floor(s)); });
const avg = new Float32Array(HALF);   // slow running level per band
// Loudness, from the waveform's RMS level (linear, so a quiet passage really is small).
// REF is the loud level of a typical modern master (about -15 dBFS); `ref` starts
// there for each track and rises to meet anything louder, letting go over ~20 s.
const REF_FLOOR = 0.18;
const RANGE_DB = 24;                   // this far below the loud level, peaks are flat
let ref = REF_FLOOR, refTrack = null;
let dyn = 0;                           // how loud this moment is, 0..1
let bins = null, wave = null;
let canvas, x, colors = () => ({ a: '#ec008c', b: '#f7941d' }), alpha = 0.7;
let w = 0, h = 0, stoppedAt = 0;

function resize() {
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = Math.max(1, w);
    canvas.height = Math.max(1, h);
    alpha = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--aurora-alpha')) || 0.7;
}

/** Band levels 0..1 from the analyser, mirrored around the centre. */
function readSpectrum(live) {
    const raw = new Float32Array(HALF);
    const an = getAnalyser();
    if (live && an) {
        if (!bins || bins.length !== an.frequencyBinCount) bins = new Uint8Array(an.frequencyBinCount);
        an.getByteFrequencyData(bins);
        const maxBin = Math.floor(bins.length * 0.72); // the top end is mostly empty
        for (let i = 0; i < HALF; i++) {
            // logarithmic bands: each covers a wider range as frequency rises
            const lo = Math.floor(2 * Math.pow(maxBin / 2, i / HALF));
            const hi = Math.max(lo + 1, Math.floor(2 * Math.pow(maxBin / 2, (i + 1) / HALF)));
            let peak = 0;
            for (let k = lo; k < hi; k++) peak = Math.max(peak, bins[k]);
            raw[i] = (peak / 255) * (1 + (i / HALF) * 0.5); // lift the quieter highs a little
        }
        // How loud is this moment? RMS of the waveform, in dB against the track's loud level.
        if (!wave || wave.length !== an.fftSize) wave = new Float32Array(an.fftSize);
        an.getFloatTimeDomainData(wave);
        let sum = 0;
        for (let k = 0; k < wave.length; k++) sum += wave[k] * wave[k];
        const rms = Math.sqrt(sum / wave.length);
        const id = cur()?.id;
        if (id !== refTrack) { refTrack = id; ref = REF_FLOOR; }
        ref = rms > ref ? ref + (rms - ref) * 0.3 : Math.max(REF_FLOOR, ref - (ref - REF_FLOOR) * 0.0015);
        const db = 20 * Math.log10(Math.max(1e-5, rms) / ref);         // 0 at the loud level, negative below
        const now = Math.max(0, Math.min(1, 1 + db / RANGE_DB));
        dyn += (Math.pow(now, 1.4) - dyn) * 0.35;

        // The shape across the bands: each band against the loudest one this frame,
        // plus a kick when a band jumps above its own recent average.
        let frameMax = 0.05;
        for (let i = 0; i < HALF; i++) frameMax = Math.max(frameMax, raw[i]);
        for (let i = 0; i < HALF; i++) {
            avg[i] += (raw[i] - avg[i]) * 0.04;
            const rel = raw[i] / frameMax;
            const lift = Math.max(0, raw[i] - avg[i]) / frameMax;
            raw[i] = Math.min(1, Math.pow(Math.max(0, rel - 0.4), 1.5) * 0.9 + lift * 1.4);
        }
    }
    for (let i = 0; i < HALF; i++) {
        // While playing, every band keeps a base glow; the music lifts it from there.
        // Paused, the target is 0, so it settles away as the canvas fades out.
        for (const c of [HALF - 1 - i, HALF + i]) {
            // Left and right get their own flicker, so the two halves never mirror exactly.
            const flicker = 0.7 + Math.random() * 0.6;
            const shape = Math.min(1, BASE * (0.85 + Math.random() * 0.3) + raw[i] * REACH[c] * flicker * 0.8);
            // Loudness scales the whole thing last, after the cap, so it always shows:
            // quiet passages sit low and subtle, the loudest parts reach full height.
            const target = live ? shape * (0.12 + 0.88 * dyn) : 0;
            // Spring toward the target: peaks leap on a hit, overshoot a little, then drop back down.
            vel[c] = (vel[c] + (target - level[c]) * 0.2) * 0.74;
            level[c] = Math.max(0, Math.min(1.1, level[c] + vel[c]));
        }
    }
}

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const mix = (p, q, t) => p.map((v, i) => Math.round(v + (q[i] - v) * t));

function draw() {
    const { a, b } = colors();
    const A = hex(a), B = hex(b);
    x.clearRect(0, 0, w, h);
    const slot = w / BANDS;
    const base = slot * 1.8; // wider than the slot: neighbouring peaks overlap and blend
    for (let i = 0; i < BANDS; i++) {
        const v = level[i];
        if (v < 0.02) continue;
        const cx = slot * (i + 0.5);
        // Height tapers from full in the middle to zero at both ends of the window.
        const off = (i + 0.5 - HALF) / HALF;
        const env = Math.pow(Math.cos((off * Math.PI) / 2), 1.3);
        const tip = h - Math.max(1, v * h * 0.95 * env);
        // centre of the window in the accent, edges in the second colour
        const [r, g, bl] = mix(A, B, Math.abs(i + 0.5 - HALF) / HALF);
        const op = Math.min(1, 0.25 + v * 0.9) * alpha * Math.min(1, env * 1.6);

        // the spike: wide at the bottom, narrowing to a point, bright to clear
        const fill = x.createLinearGradient(0, h, 0, tip);
        fill.addColorStop(0, `rgba(${r},${g},${bl},${op})`);
        fill.addColorStop(0.55, `rgba(${r},${g},${bl},${op * 0.45})`);
        fill.addColorStop(1, `rgba(${r},${g},${bl},0)`);
        x.fillStyle = fill;
        x.beginPath();
        x.moveTo(cx - base / 2, h);
        x.quadraticCurveTo(cx - base * 0.12, h - (h - tip) * 0.35, cx, tip);
        x.quadraticCurveTo(cx + base * 0.12, h - (h - tip) * 0.35, cx + base / 2, h);
        x.closePath();
        x.fill();

        // the hot spot at its base
        const glow = x.createRadialGradient(cx, h, 0, cx, h, base * (0.6 + v));
        glow.addColorStop(0, `rgba(${r},${g},${bl},${op * 0.8})`);
        glow.addColorStop(1, `rgba(${r},${g},${bl},0)`);
        x.fillStyle = glow;
        x.fillRect(cx - base * 2, h - base * 2, base * 4, base * 2);
    }
}

// The loop runs only while there's something to draw: it stops once the aurora has faded out
// after a pause, and the player's next play starts it again (wake).
let last = 0, running = false;
function frame(t) {
    if ((document.hidden || S.compact) && !P.playing) return sleep(); // paused where it doesn't show
    if (t - last < 33 || document.hidden || S.compact) { requestAnimationFrame(frame); return; } // ~30 fps
    last = t;
    const playing = P.playing && cur()?.kind !== 'video' && !reducedMotion();
    canvas.classList.toggle('on', playing);
    if (playing) stoppedAt = 0;
    else {
        stoppedAt ||= t;
        if (t - stoppedAt > FADE_MS) return sleep(); // faded out
    }
    requestAnimationFrame(frame);
    readSpectrum(playing);
    draw();
}

function sleep() {
    canvas.classList.remove('on');
    level.fill(0); vel.fill(0);
    x.clearRect(0, 0, w, h);
    running = false;
}

function wake() {
    if (running || !canvas) return;
    running = true;
    requestAnimationFrame(frame);
}

export function startAurora(el, getColors) {
    canvas = el;
    x = canvas.getContext('2d');
    colors = getColors;
    resize();
    new ResizeObserver(resize).observe(canvas);
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', resize);
    on('state', wake);
    on('track', wake);
    wake();
}
