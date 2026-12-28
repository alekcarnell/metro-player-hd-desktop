'use strict';
// Podcast episodes saved to the podcasts library: <folder>/<podcast>/<2026-12-15 Title>.<ext>, with the
// podcast's picture beside them as cover.jpg. From there they're files like any others: they play
// without a connection and sync to a device. Which file is which episode is kept in podcasts.json.
//
// The address, the type and the size are whatever a feed says, so: requests go through the same
// guarded fetch as streaming (see podcastFetch in main.js), names are made safe, only audio extensions
// are written, a page instead of audio is refused, and a download that never ends is cut off.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const EventEmitter = require('events');
const { AUDIO, safeName, idFor } = require('./paths');

const AT_ONCE = 2;
const MAX_BYTES = 2 * 1024 * 1024 * 1024;
const STALL_MS = 60 * 1000; // no bytes for this long: give up
const PROGRESS_MS = 250;
const MAX_CHARS = 120; // of a name, as on a device
const MAX_NAME_BYTES = 200; // file systems allow 255
const PART = '.part';
const NOT_AUDIO = /^(text\/|image\/|application\/(json|xml|xhtml|rss|atom|pdf))/i;
const TYPE_EXT = [
    [/mpeg|mp3/i, '.mp3'], [/mp4|m4a|x-m4/i, '.m4a'], [/aac/i, '.aac'], [/opus/i, '.opus'], [/ogg/i, '.ogg'], [/flac/i, '.flac'], [/wav/i, '.wav'],
];

/** Cuts a name to what a file system takes, without splitting a character. */
function fit(name, chars, bytes) {
    const all = [...name].slice(0, chars);
    while (Buffer.byteLength(all.join('')) > bytes) all.pop();
    return all.join('').trim();
}

/** A name for a file or folder the library scan sees: one starting with a dot is skipped as hidden. */
const visible = (s, fallback) => safeName(String(s || '').replace(/^[\s.]+/, ''), fallback).toWellFormed();

const seriesDir = (feed) => fit(visible(feed.title, 'Podcast'), MAX_CHARS, MAX_NAME_BYTES);

/** The extension for an episode, always one of the audio ones: from its address, then from the types it came with. */
function episodeExt(url, ...types) {
    let ext = '';
    try { ext = path.extname(new URL(url).pathname).toLowerCase(); } catch { /* none */ }
    if (AUDIO.has(ext)) return ext;
    for (const t of types) for (const [re, e] of TYPE_EXT) if (re.test(t || '')) return e;
    return '.mp3';
}

/** "2026-12-15 Minidisc Forever.mp3" */
function episodeFile(ep, ext) {
    const d = ep.date ? new Date(ep.date) : null;
    const two = (n) => String(n).padStart(2, '0');
    const day = d && d.getFullYear() >= 1990 && d.getFullYear() <= 9999 ? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ` : '';
    return fit(visible(day + ep.title, 'Episode'), MAX_CHARS - ext.length, MAX_NAME_BYTES - ext.length - PART.length - 1) + ext;
}

const isVideo = (ep) => /^video\//i.test(ep.type || '');
const exists = (p) => fsp.access(p).then(() => true, () => false);

class Downloads extends EventEmitter {
    /**
     * podcasts: the subscriptions (podcasts.js), which keep the list of files.
     * fetch(url, options, from): see podcastFetch in main.js. folder(): the podcasts library's folder.
     * library: add(file) puts a file in the collection and gives its id, drop(file) takes it out.
     * trash(file): deletes a file. Emits 'progress' { feed, id, done, total } (total is null when it isn't known),
     * then { feed, id, finished: true }, however it ended.
     */
    constructor({ podcasts, fetch, folder, library, trash = (f) => fsp.unlink(f), maxBytes = MAX_BYTES, stallMs = STALL_MS }) {
        super();
        Object.assign(this, { podcasts, fetch, folder, library, trash, maxBytes, stallMs });
        this.jobs = new Map(); // "feed/episode" -> { feed, id, done, total, abort, file, part, result }
        this.active = 0;
        this.waiting = [];
    }

    /** What's downloading or waiting to: [{ feed, id, done, total }]. */
    state() { return [...this.jobs.values()].map(({ feed, id, done, total }) => ({ feed, id, done, total })); }

    /** Saves an episode. Resolves to its id in the collection; joins the download when it's already running. */
    start(feedId, epId) {
        const key = `${feedId}/${epId}`;
        const running = this.jobs.get(key);
        if (running) return running.result;
        const feed = this.podcasts.find(feedId), ep = feed?.episodes.find((e) => e.id === epId), url = this.podcasts.enclosure(feedId, epId);
        if (!url) return Promise.reject(new Error('That episode isn’t in the podcast any more.'));
        if (isVideo(ep)) return Promise.reject(new Error('Video episodes can’t be downloaded.'));
        const job = { feed: feedId, id: epId, done: 0, total: null, abort: new AbortController(), file: null, part: null };
        this.jobs.set(key, job);
        job.result = this.inTurn(job, () => this.run(job, feed, ep, url)).finally(() => {
            this.jobs.delete(key);
            this.podcasts.emit('changed');
            this.emit('progress', { feed: feedId, id: epId, finished: true });
        });
        this.emit('progress', { feed: feedId, id: epId, done: 0, total: null });
        return job.result;
    }

    cancel(feedId, epId) {
        const job = this.jobs.get(`${feedId}/${epId}`);
        job?.abort.abort(new Error('canceled'));
        return Boolean(job);
    }

    /** At most AT_ONCE at a time; the rest wait, in order, and can be canceled while they do. */
    async inTurn(job, fn) {
        const { signal } = job.abort;
        while (this.active >= AT_ONCE && !signal.aborted) {
            await new Promise((resolve) => {
                this.waiting.push(resolve);
                signal.addEventListener('abort', resolve, { once: true });
            });
        }
        if (signal.aborted) throw canceled();
        this.active++;
        try { return await fn(); } finally {
            this.active--;
            for (const wake of this.waiting.splice(0)) wake(); // the first takes the turn, the rest wait again
        }
    }

    async run(job, feed, ep, url) {
        const saved = this.podcasts.savedPath(feed.id, ep.id);
        if (saved && await exists(saved)) return this.library.add(saved);
        const dir = path.join(await this.folder(), seriesDir(feed));
        const { signal } = job.abort;
        let stall = null;
        const alive = () => { clearTimeout(stall); stall = setTimeout(() => job.abort.abort(new Error('stalled')), this.stallMs); };
        let fh = null, reader = null;
        const letGo = () => { reader?.cancel().catch(() => {}); };
        signal.addEventListener('abort', letGo, { once: true });
        try {
            alive();
            const res = await this.fetch(url, { signal }, feed.url);
            const type = res.headers.get('content-type') || '';
            if (!res.ok) throw new Error(`The episode didn’t download (HTTP ${res.status}).`);
            if (NOT_AUDIO.test(type) || !res.body) throw new Error('That address didn’t send an audio file.');
            // A compressed reply's length isn't the file's.
            const length = res.headers.get('content-encoding') ? 0 : Number(res.headers.get('content-length')) || 0;
            if (length > this.maxBytes) throw new Error('That episode is too large to download.');
            job.total = length || null;
            const file = await this.freeName(job, dir, ep, episodeExt(url, type, ep.type));
            await fsp.mkdir(dir, { recursive: true });
            job.part = path.join(dir, `.${path.basename(file)}${PART}`);
            fh = await fsp.open(job.part, 'w');
            reader = res.body.getReader();
            let told = 0;
            for (;;) {
                const { value: chunk, done } = await reader.read();
                if (done || signal.aborted) break;
                alive();
                if (!job.done && /^\s*<(!doctype|html|\?xml)/i.test(Buffer.from(chunk.subarray(0, 200)).toString('latin1'))) throw new Error('That address didn’t send an audio file.');
                job.done += chunk.length;
                if (job.done > this.maxBytes) throw new Error('That episode is too large to download.');
                for (let at = 0; at < chunk.length;) at += (await fh.write(chunk, at)).bytesWritten;
                if (Date.now() - told > PROGRESS_MS) {
                    told = Date.now();
                    this.emit('progress', { feed: feed.id, id: ep.id, done: job.done, total: job.total });
                }
            }
            if (signal.aborted) throw signal.reason;
            if (!job.done || (length && job.done !== length)) throw new Error('The episode was cut short. Try again.');
            await fh.close();
            fh = null;
            await fsp.rename(job.part, file);
            job.part = null;
            await this.podcasts.saveCover(feed, dir).catch((err) => console.warn('[podcasts] cover:', err.message));
            this.podcasts.setSaved(feed.id, ep.id, file);
            return await this.library.add(file);
        } catch (err) {
            throw friendly(err, signal);
        } finally {
            clearTimeout(stall);
            signal.removeEventListener('abort', letGo);
            letGo();
            await fh?.close().catch(() => {});
            if (job.part) await fsp.unlink(job.part).catch(() => {});
        }
    }

    /** Where to put an episode: another one there with the same name (a daily "News") doesn't get replaced. */
    async freeName(job, dir, ep, ext) {
        let file = path.join(dir, episodeFile(ep, ext));
        const there = await exists(file);
        if (there || [...this.jobs.values()].some((j) => j.file === file)) file = path.join(dir, `${path.basename(file, ext)} ${idFor(ep.id).slice(0, 6)}${ext}`);
        job.file = file;
        return file;
    }

    /** Deletes a downloaded episode's file, and the podcast's folder when only its cover is left there. */
    async remove(feedId, epId) {
        const file = this.podcasts.savedPath(feedId, epId);
        if (!file) return false;
        if (await exists(file)) await this.trash(file);
        this.podcasts.setSaved(feedId, epId, null);
        await this.podcasts.dropCover(this.podcasts.find(feedId), path.dirname(file)).catch(() => {});
        this.library.drop(file);
        this.podcasts.emit('changed');
        return true;
    }

    /** Quitting: stops everything and clears up straight away. */
    stop() {
        for (const job of this.jobs.values()) {
            job.abort.abort(new Error('canceled'));
            if (job.part) { try { fs.unlinkSync(job.part); } catch { /* not there yet */ } }
        }
    }
}

function canceled() { return Object.assign(new Error('Download stopped.'), { canceled: true }); }

/** What to tell the user about a failed download. */
function friendly(err, signal) {
    if (signal.aborted) return signal.reason?.message === 'stalled' ? new Error('The download stopped responding. Try again.') : canceled();
    if (err.code === 'ENOSPC') return new Error('There isn’t enough space for that episode.');
    if (err.code === 'EACCES' || err.code === 'EROFS' || err.code === 'EPERM') return new Error('The Podcasts folder can’t be written to.');
    if (/^(The|That|Video)/.test(err.message)) return err;
    console.warn('[podcasts] download:', err.message);
    return new Error('The episode didn’t download. Check your internet connection and try again.');
}

module.exports = { Downloads, episodeFile, episodeExt, seriesDir };
