'use strict';
// A small JSON file store. Reads once at startup, writes atomically
// (temp file + rename) and debounces bursts of changes into one write.
//
// The debounced save is turned into text a slice at a time: the library index is ~27 MB of JSON,
// and doing that in one go held up the main process (and with it playback and the window's
// requests) for about half a second. flush() still writes in one go, for quitting and for tests.

const fs = require('fs');
const path = require('path');

const fsp = fs.promises;
const SLICE = 500; // entries of a large object turned into text between pauses (longest stall ~50 ms for the 27 MB index)
const LARGE = 4 * SLICE; // objects with more entries than this are written in slices

const tick = () => new Promise((r) => setImmediate(r));

/**
 * Writes an object with many entries as JSON a slice at a time, through put(text), with a pause
 * after each slice. Entries that change or go while this runs are written as they are when their
 * slice is reached; the next save (there always is one after a change) catches up.
 */
async function writeObject(obj, put) {
    const keys = Object.keys(obj);
    let sep = '{';
    for (let i = 0; i < keys.length; i += SLICE) {
        const out = [];
        for (const key of keys.slice(i, i + SLICE)) {
            const v = obj[key];
            if (v !== undefined) out.push(`${JSON.stringify(key)}:${JSON.stringify(v)}`);
        }
        if (out.length) { await put(sep + out.join(',')); sep = ','; }
        await tick();
    }
    await put(sep === '{' ? '{}' : '}');
}

class JsonStore {
    constructor(file, defaults) {
        this.file = file;
        this.data = structuredClone(defaults);
        this.timer = null;
        this.writing = null; // the running sliced write, if any
        this.again = false; // a save was asked for while writing: write once more after it
        this.gen = 0; // bumped by flush(), so a sliced write that started before it can't replace it
        try {
            const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (raw && typeof raw === 'object') this.data = { ...this.data, ...raw };
        } catch (err) {
            if (err.code !== 'ENOENT') {
                // Keep the unreadable file for the user instead of overwriting it.
                try { fs.renameSync(file, `${file}.broken-${Date.now()}`); } catch { /* ignore */ }
                console.error(`[store] ${path.basename(file)} could not be read; starting fresh.`, err.message);
            }
        }
    }

    save(delay = 400) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.write(), delay);
    }

    /** The debounced save, sliced so it never holds up the main process for long. Resolves when written. */
    write() {
        clearTimeout(this.timer);
        this.timer = null;
        if (this.writing) { this.again = true; return this.writing; }
        this.writing = this.writeSliced()
            .catch((err) => { console.error(`[store] couldn't save ${path.basename(this.file)}:`, err.message); return false; })
            .finally(() => {
                this.writing = null;
                if (this.again) { this.again = false; this.write(); }
            });
        return this.writing;
    }

    async writeSliced() {
        const gen = this.gen;
        await fsp.mkdir(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.saving`; // apart from flush()'s, which may run while this one writes
        const fh = await fsp.open(tmp, 'w');
        try {
            // Written as it's made, so there's never one huge string to build and encode at once.
            const put = (text) => fh.write(text);
            let sep = '{';
            for (const [k, v] of Object.entries(this.data)) {
                if (v === undefined) continue;
                await put(`${sep}${JSON.stringify(k)}:`);
                sep = ',';
                if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > LARGE) await writeObject(v, put);
                else await put(JSON.stringify(v));
            }
            await put(sep === '{' ? '{}' : '}');
        } finally {
            await fh.close();
        }
        if (gen !== this.gen) { await fsp.rm(tmp, { force: true }); return false; } // flush() wrote newer data meanwhile
        fs.renameSync(tmp, this.file); // in the same turn as the check, so a flush() can't come between
        return true;
    }

    /** Writes now, in one go. A failed write (disk full, read-only folder) is logged, not thrown. */
    flush() {
        clearTimeout(this.timer);
        this.timer = null;
        this.gen++;
        this.again = false;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            const tmp = `${this.file}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(this.data));
            fs.renameSync(tmp, this.file);
            return true;
        } catch (err) {
            console.error(`[store] couldn't save ${path.basename(this.file)}:`, err.message);
            return false;
        }
    }
}

module.exports = { JsonStore };
