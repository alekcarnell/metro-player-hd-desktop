'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Updates, packageKind } = require('../src/main/updates');

const tmp = (t) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-upd-'));
    t.after(() => { fs.chmodSync(d, 0o700); fs.rmSync(d, { recursive: true, force: true }); });
    return d;
};
const soon = () => new Promise((r) => setTimeout(r, 160));

/** An app running from an AppImage in a temporary folder, with a stand-in for electron-updater. */
function setup(t, { answer = { isUpdateAvailable: true, updateInfo: { version: '9.1.0' } } } = {}) {
    const dir = tmp(t);
    const target = path.join(dir, 'Metro.AppImage');
    const file = path.join(dir, 'pending.AppImage');
    fs.writeFileSync(target, 'old', { mode: 0o755 });
    fs.writeFileSync(file, 'new', { mode: 0o644 });
    const updater = Object.assign(new EventEmitter(), {
        checkForUpdates: async () => { if (answer instanceof Error) throw answer; return answer; },
        downloadUpdate: async () => { for (const p of [0.2, 0.9, 50.5, 100]) updater.emit('download-progress', { percent: p }); return [file]; },
        quitAndInstall: (...a) => { updater.installed = a; },
    });
    const app = { isPackaged: true, quits: 0, quit() { this.quits++; } };
    const started = [];
    const u = new Updates({
        app, platform: 'linux', resources: path.join(dir, 'mount', 'resources'), env: { APPIMAGE: target, APPDIR: path.join(dir, 'mount') },
        load: () => updater, start: (...a) => { started.push(a); return { unref() {} }; },
    });
    const states = [], problems = [];
    u.on('changed', (i) => states.push(i.state === 'downloading' ? i.percent : i.state));
    u.on('problem', (text) => problems.push(text));
    return { u, dir, target, file, updater, app, started, states, problems };
}

test('updates: only installed copies can update themselves', (t) => {
    const dir = tmp(t);
    const at = (o) => packageKind({ packaged: true, platform: 'linux', resources: dir, env: {}, ...o });
    assert.equal(at({ packaged: false }), null);
    assert.equal(at({ platform: 'win32' }), 'nsis');
    assert.equal(at({ platform: 'darwin' }), null);
    assert.equal(at({}), null);
    assert.equal(at({ env: { APPIMAGE: '/a/x.AppImage', APPDIR: dir }, resources: path.join(dir, 'resources') }), 'AppImage');
    // Started from another program's AppImage, whose variables are inherited: that file must be left alone.
    assert.equal(at({ env: { APPIMAGE: '/a/other.AppImage', APPDIR: '/tmp/.mount_other' } }), null);
    fs.writeFileSync(path.join(dir, 'package-type'), 'deb\n');
    assert.equal(at({ env: { APPIMAGE: '/a/other.AppImage', APPDIR: '/tmp/.mount_other' } }), 'deb');
});

test('updates: check, download and restart swap the AppImage and start it once this copy has closed', async (t) => {
    const s = setup(t);
    await s.u.check();
    assert.equal(s.u.info().version, '9.1.0');
    await s.u.download();
    assert.equal(fs.readFileSync(s.target, 'utf8'), 'old'); // nothing is touched before the restart
    s.u.restart();
    s.u.restart(); // a second click does nothing
    await soon();
    assert.deepEqual(s.states, ['checking', 'available', 0, 50, 100, 'ready', 'installing']);
    assert.equal(fs.readFileSync(s.target, 'utf8'), 'new');
    assert.equal(fs.statSync(s.target).mode & 0o777, 0o755);
    assert.equal(s.app.quits, 1);
    assert.equal(s.started.length, 1);
    assert.deepEqual(s.started[0][1].slice(-2), [String(process.pid), s.target]);
    assert.equal(s.updater.installed, undefined);
    assert.deepEqual(fs.readdirSync(s.dir).sort(), ['Metro.AppImage', 'pending.AppImage']);
});

test('updates: steps out of order do nothing, and nothing is downloaded or installed unasked', async (t) => {
    const s = setup(t);
    await s.u.download();
    s.u.restart();
    s.u.finish();
    assert.deepEqual(s.states, []);
    await s.u.check();
    assert.equal(s.updater.autoDownload, false);
    assert.equal(s.updater.autoInstallOnAppQuit, false);
    assert.equal(fs.readFileSync(s.target, 'utf8'), 'old');
});

test('updates: every installation sends the same id', async (t) => {
    const s = setup(t);
    await s.u.check();
    assert.deepEqual(s.updater.requestHeaders, { 'x-user-staging-id': '00000000-0000-0000-0000-000000000000' });
});

test('updates: up to date, and offline', async (t) => {
    const a = setup(t, { answer: { isUpdateAvailable: false, updateInfo: { version: '0.1.0' } } });
    await a.u.check();
    assert.equal(a.u.info().state, 'none');
    const b = setup(t, { answer: new Error('net::ERR_INTERNET_DISCONNECTED') });
    await b.u.check();
    assert.equal(b.u.info().state, 'idle');
    assert.deepEqual(b.problems, ['Couldn’t check for updates']);
});

test('updates: a download that fails can be tried again', async (t) => {
    const s = setup(t);
    await s.u.check();
    const good = s.updater.downloadUpdate;
    s.updater.downloadUpdate = async () => { throw new Error('sha512 checksum mismatch'); };
    await s.u.download();
    assert.equal(s.u.info().state, 'available');
    assert.deepEqual(s.problems, ['Couldn’t download the update']);
    s.updater.downloadUpdate = good;
    await s.u.download();
    assert.equal(s.u.info().state, 'ready');
});

test('updates: the old AppImage survives a swap that fails, and the app stays open', async (t) => {
    const s = setup(t);
    await s.u.check();
    await s.u.download();
    fs.rmSync(s.file);
    s.u.restart();
    await soon();
    assert.equal(fs.readFileSync(s.target, 'utf8'), 'old');
    assert.equal(s.app.quits, 0);
    assert.equal(s.u.info().state, 'ready');
    assert.deepEqual(s.problems, ['Couldn’t install the update']);
});

test('updates: closing the app with an update ready puts it in place, without starting it', async (t) => {
    const s = setup(t);
    await s.u.check();
    await s.u.download();
    s.u.finish();
    assert.equal(fs.readFileSync(s.target, 'utf8'), 'new');
    assert.equal(s.started.length, 0);
});

test('updates: packages are left to electron-updater, and a refused password goes back to ready', async (t) => {
    const s = setup(t);
    const res = path.join(s.dir, 'res');
    fs.mkdirSync(res);
    fs.writeFileSync(path.join(res, 'package-type'), 'rpm');
    const u = new Updates({ app: s.app, platform: 'linux', resources: res, env: {}, load: () => s.updater });
    const problems = [];
    u.on('problem', (text) => problems.push(text));
    await u.check();
    await u.download();
    u.restart();
    await soon();
    assert.deepEqual(s.updater.installed, [true, true]);
    s.updater.emit('error', new Error('Command pkexec exited with code 126'));
    assert.equal(u.info().state, 'ready');
    assert.deepEqual(problems, ['Couldn’t install the update']);
});
