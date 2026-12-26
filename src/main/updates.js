'use strict';
// Updates from this project's GitHub releases, through electron-updater: check, download, restart,
// each only when asked. Its latest.yml (Windows) and latest-linux.yml name the newest version's
// files with their SHA-512, which every download has to match. Where it looks is in
// resources/app-update.yml, written by electron-builder.
//
// The Windows installer, .deb and .rpm are installed by electron-updater (the last two ask for the
// password). An AppImage is replaced here instead: electron-updater deletes the old file before it
// moves the new one in, and starts the new copy while this one is still closing, which the
// single-instance lock would turn away.

const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// electron-updater sends an id of its own for each installation, for releases that go to a share
// of users at a time. Those aren't used here, so everyone sends the same one.
const SAME_ID = '00000000-0000-0000-0000-000000000000';

// Starts the new AppImage once this copy has closed (or after 30 s). A child is handed every file this
// app has open, among them the old AppImage's mount and wireless sync's port, which would stay in use
// for as long as the new copy ran: they are closed first. Only bash can close those above 9.
const SHELL = ['/bin/bash', '/bin/sh'].find((f) => fs.existsSync(f)) || '/bin/sh';
const START_AFTER = `if [ -n "$BASH_VERSION" ]; then for f in /proc/$$/fd/*; do n=\${f##*/}; [ "$n" -gt 2 ] && eval "exec $n>&-"; done; fi
i=0; while kill -0 "$1" 2>/dev/null && [ $i -lt 150 ]; do sleep 0.2; i=$((i+1)); done
exec "$2"`;

/** How this copy was installed: 'nsis', 'AppImage', 'deb', 'rpm', or null where it can't update itself. */
function packageKind({ packaged, platform, resources, env }) {
    if (!packaged) return null;
    if (platform === 'win32') return 'nsis';
    if (platform !== 'linux') return null;
    try {
        const type = fs.readFileSync(path.join(resources, 'package-type'), 'utf8').trim();
        if (type === 'deb' || type === 'rpm') return type;
    } catch { /* not from a package */ }
    // An app started from another program's AppImage inherits its variables, so this has to be running from the one named.
    const { APPIMAGE, APPDIR } = env;
    return APPIMAGE && path.isAbsolute(APPIMAGE) && APPDIR && resources.startsWith(APPDIR + path.sep) ? 'AppImage' : null;
}

/** Puts `file` in the place of the AppImage at `target`, which stays as it was if anything goes wrong. */
function replaceAppImage(file, target) {
    const real = fs.realpathSync(target);
    const fresh = `${real}.new`;
    try {
        fs.copyFileSync(file, fresh, fs.constants.COPYFILE_FICLONE);
        fs.chmodSync(fresh, fs.statSync(real).mode | 0o100);
        fs.renameSync(fresh, real);
    } catch (err) {
        fs.rmSync(fresh, { force: true });
        throw err;
    }
}

/**
 * state: idle → checking → none | available → downloading → ready → installing.
 * Emits 'changed' with info(), and 'problem' with a line for the status bar and the error.
 */
class Updates extends EventEmitter {
    constructor({ app, resources = process.resourcesPath, platform = process.platform, env = process.env, load = () => require('electron-updater').autoUpdater, start = spawn }) {
        super();
        Object.assign(this, { app, env, load, start });
        this.kind = packageKind({ packaged: app.isPackaged, platform, resources, env });
        this.state = 'idle';
        this.version = '';
        this.percent = 0;
        this.file = null; // the downloaded package
    }

    info() {
        return { supported: Boolean(this.kind), state: this.state, version: this.version, percent: this.percent };
    }

    set(state, more = {}) {
        Object.assign(this, { state }, more);
        this.emit('changed', this.info());
    }

    /** Loaded on first use, to keep it out of start-up. */
    get updater() {
        if (this.loaded) return this.loaded;
        const u = this.load();
        u.logger = { info() {}, warn: (m) => console.warn('[updates]', m), error: (m) => console.error('[updates]', m) };
        u.autoDownload = false;
        u.autoInstallOnAppQuit = this.kind === 'nsis'; // an AppImage is done in finish(); the others would ask for a password on closing
        u.disableDifferentialDownload = true; // always the whole file, so every update goes the same way
        u.disableWebInstaller = true;
        u.requestHeaders = { 'x-user-staging-id': SAME_ID };
        u.on('download-progress', (p) => {
            const percent = Math.floor(p.percent) || 0;
            if (this.state === 'downloading' && percent !== this.percent) this.set('downloading', { percent });
        });
        // Failed checks and downloads are also thrown where they were asked for; this is for installing.
        u.on('error', (err) => { if (this.state === 'installing') this.failed('ready', 'Couldn’t install the update', err); });
        return (this.loaded = u);
    }

    failed(state, text, err) {
        this.set(state);
        this.emit('problem', text, err);
    }

    async check() {
        if (!this.kind || !['idle', 'none', 'available'].includes(this.state)) return;
        this.set('checking');
        try {
            const r = await this.updater.checkForUpdates();
            if (r?.isUpdateAvailable) this.set('available', { version: String(r.updateInfo.version) });
            else this.set('none');
        } catch (err) {
            this.failed('idle', 'Couldn’t check for updates', err);
        }
    }

    async download() {
        if (this.state !== 'available') return;
        this.set('downloading', { percent: 0 });
        try {
            [this.file] = await this.updater.downloadUpdate();
            this.set('ready');
        } catch (err) {
            this.failed('available', 'Couldn’t download the update', err);
        }
    }

    /** Installs the downloaded update and starts the app again. */
    restart() {
        if (this.state !== 'ready') return;
        this.set('installing');
        // The password prompt for a .deb or .rpm holds up this process, so the window is told first.
        setTimeout(() => {
            try {
                if (this.kind !== 'AppImage') { this.updater.quitAndInstall(true, true); return; }
                replaceAppImage(this.file, this.env.APPIMAGE);
                this.start(SHELL, ['-c', START_AFTER, 'sh', String(process.pid), this.env.APPIMAGE],
                    { detached: true, stdio: 'ignore', cwd: os.homedir(), env: this.env }).unref();
                this.app.quit();
            } catch (err) {
                this.failed('ready', 'Couldn’t install the update', err);
            }
        }, 100);
    }

    /** On closing: an AppImage that was downloaded but not restarted into is put in place for next time. */
    finish() {
        if (this.kind !== 'AppImage' || this.state !== 'ready') return;
        try { replaceAppImage(this.file, this.env.APPIMAGE); } catch (err) { console.error('[updates] couldn’t install:', err); }
    }
}

module.exports = { Updates, packageKind, replaceAppImage };
