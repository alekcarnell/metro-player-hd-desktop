// The drawn device pictures (renderer/js/phoneart.js).
import test from 'node:test';
import assert from 'node:assert/strict';

const { shape, devicePicture, deviceIcon } = await import('../src/renderer/js/phoneart.js');
const pixel = { w: 1080, h: 2400, mm: 63.6, corner: 70, cutout: { x: 508, y: 38, w: 64, h: 64 } };

test('a phone is drawn to its own proportions', () => {
    const g = shape('phone', pixel);
    assert.ok(Math.abs(g.sh / g.sw - 2400 / 1080) < 1e-9);
    assert.ok(Math.abs(g.sh + g.b * 2 - 322) < 1e-9, 'always the same height');
    assert.ok(Math.abs(g.cut.x + g.cut.w / 2 - g.sw / 2) < 1e-9, 'its camera is in the middle');
    assert.ok(shape('phone', { ...pixel, h: 2520 }).bw < g.bw, 'a taller screen makes a narrower phone');
});

test('a phone that sent no measurements, and a player, still get a picture', () => {
    for (const kind of ['phone', 'device']) for (const live of [true, false]) {
        const s = devicePicture({ kind, live, screen: null });
        assert.match(s, /^<svg class="dev-pic"/);
        assert.doesNotMatch(s, /NaN|undefined|null/);
    }
    assert.doesNotMatch(devicePicture({ kind: 'phone', live: true }), /<text|<image/, 'nothing on its screen');
});

test('a sync takes over the screen, and covers are escaped', () => {
    const s = devicePicture({ kind: 'phone', live: true, screen: pixel, sync: { done: 3, total: 12, art: 'x"><script>' } });
    assert.match(s, />3 of 12</);
    assert.match(s, /scale\(0\.25 1\)/);
    assert.doesNotMatch(s, /<script>/);
});

test('the bottom bar icon grows while syncing, only when connected', () => {
    const size = (live, state) => /width%3D%22(\d+)/.exec(deviceIcon({ kind: 'phone', live, state, dark: false }))[1];
    assert.equal(size(true, 'default'), '17');
    assert.equal(size(true, 'sync'), '19');
    assert.equal(size(false, 'sync'), '17');
    assert.equal(size(false, 'drag'), '19');
});
