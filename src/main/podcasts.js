'use strict';
// Podcast subscriptions: RSS feeds fetched in the main process, stored in
// <userData>/podcasts.json. Episodes stream through media://lib/episode/…
// (see main.js), so the renderer never talks to the network itself.

const EventEmitter = require('events');
const { XMLParser } = require('fast-xml-parser');
const { idFor } = require('./paths');
const { JsonStore } = require('./store');

const MAX_FEED_BYTES = 15 * 1024 * 1024;
const MAX_ART_BYTES = 8 * 1024 * 1024; // as Library.saveArt
const MAX_EPISODES = 300;
const MAX_TEXT = 20000; // characters of a title or description looked at
const KEEP_NEW = 3; // a new subscription marks all but the latest three as played

const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

function text(v) {
    if (v == null) return '';
    if (typeof v === 'object') return text(v['#text'] ?? '');
    return String(v).trim();
}

function stripHtml(v) {
    return text(v).slice(0, MAX_TEXT)
        .replace(/<[^<>]*>/g, ' ') // stops at the next "<": running on to the end from each one took hours on a hostile feed
        .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

/** itunes:duration as seconds: "3600", "61:05" or "1:01:05". */
function parseDuration(v) {
    const s = text(v);
    if (!s) return null;
    if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
    const parts = s.split(':').map(Number);
    if (parts.length > 3 || parts.some((n) => !Number.isFinite(n))) return null;
    return parts.reduce((t, n) => t * 60 + n, 0);
}

function httpUrl(s) {
    try {
        const u = new URL(String(s).trim());
        return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
    } catch { return null; }
}

/** A reply's bytes, or null once there are more than max, however long it claims to be. */
async function readCapped(res, max) {
    if (Number(res.headers.get('content-length')) > max) { await res.body?.cancel(); return null; }
    const chunks = [];
    let size = 0;
    for await (const c of res.body || []) {
        size += c.length;
        if (size > max) return null; // leaving the loop cancels the download
        chunks.push(c);
    }
    return Buffer.concat(chunks);
}

function parseFeed(xml) {
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#text', htmlEntities: true });
    let doc;
    try { doc = parser.parse(xml); } catch { doc = null; }
    const channel = arr(doc?.rss?.channel)[0];
    if (!channel) throw new Error('That address isn’t a podcast feed. Paste the RSS feed address, which often ends in .xml, .rss or /feed.');
    const image = httpUrl(arr(channel['itunes:image'])[0]?.['@href'] || text(arr(channel.image)[0]?.url));
    const episodes = arr(channel.item).map((it) => {
        const enc = arr(it.enclosure)[0];
        const url = httpUrl(enc?.['@url']);
        if (!url) return null;
        return {
            id: idFor(text(it.guid) || url),
            title: stripHtml(it.title).slice(0, 500) || 'Untitled episode',
            date: Date.parse(text(it.pubDate)) || null,
            duration: parseDuration(it['itunes:duration']),
            url,
            type: String(enc['@type'] || ''),
            summary: stripHtml(it['itunes:summary'] || it.description).slice(0, 600),
        };
    }).filter(Boolean).slice(0, MAX_EPISODES);
    return {
        title: stripHtml(channel.title).slice(0, 500) || 'Untitled podcast',
        author: stripHtml(channel['itunes:author'] || channel.author || '').slice(0, 500),
        description: stripHtml(channel['itunes:summary'] || channel.description).slice(0, 800),
        image,
        episodes,
    };
}

class Podcasts extends EventEmitter {
    /** fetch(url, options, from): from is the feed the address came out of, which decides where it may go (see main.js). */
    constructor({ file, fetch, saveArt }) {
        super();
        this.store = new JsonStore(file, { feeds: [] });
        this.fetch = fetch;
        this.saveArt = saveArt;
    }

    list() { return this.store.data.feeds; }

    find(id) { return this.store.data.feeds.find((f) => f.id === id) || null; }

    async fetchFeed(url) {
        const href = httpUrl(url);
        if (!href) throw new Error('Feed addresses start with http:// or https://.');
        let res;
        try {
            res = await this.fetch(href, { signal: AbortSignal.timeout(20000) }, href);
        } catch {
            throw new Error('The feed didn’t load. Check your internet connection and the address, then try again.');
        }
        if (!res.ok) throw new Error(`The feed didn’t load (HTTP ${res.status}). Check the address and try again.`);
        const bytes = await readCapped(res, MAX_FEED_BYTES);
        if (!bytes) throw new Error('That feed is too large to read.');
        return parseFeed(new TextDecoder().decode(bytes));
    }

    async fetchArt(url, feedUrl) {
        const href = httpUrl(url);
        if (!href) return null;
        try {
            const res = await this.fetch(href, { signal: AbortSignal.timeout(20000) }, feedUrl);
            if (!res.ok) return null;
            return await this.saveArt(await readCapped(res, MAX_ART_BYTES), res.headers.get('content-type'));
        } catch { return null; }
    }

    async subscribe(url) {
        const href = httpUrl(url);
        if (!href) throw new Error('Feed addresses start with http:// or https://.');
        const id = idFor(href);
        if (this.find(id)) { await this.refresh(id); return this.find(id); }
        const f = await this.fetchFeed(href);
        const feed = {
            id, url: href, title: f.title, author: f.author, description: f.description,
            art: await this.fetchArt(f.image, href), added: Date.now(), checked: Date.now(),
            episodes: f.episodes.map((e, i) => ({ ...e, played: i >= KEEP_NEW })),
        };
        this.store.data.feeds.push(feed);
        this.store.save();
        this.emit('changed');
        return feed;
    }

    async refresh(id) {
        const feeds = id ? [this.find(id)].filter(Boolean) : this.store.data.feeds;
        const errors = [];
        for (const feed of feeds) {
            try {
                const f = await this.fetchFeed(feed.url);
                const known = new Map(feed.episodes.map((e) => [e.id, e]));
                feed.episodes = f.episodes.map((e) => ({ ...e, played: known.get(e.id)?.played ?? false }));
                Object.assign(feed, { title: f.title, author: f.author, description: f.description, checked: Date.now() });
                if (!feed.art && f.image) feed.art = await this.fetchArt(f.image, feed.url);
            } catch (err) {
                errors.push(`${feed.title}: ${err.message}`);
            }
        }
        this.store.save();
        this.emit('changed');
        return { errors };
    }

    remove(id) {
        this.store.data.feeds = this.store.data.feeds.filter((f) => f.id !== id);
        this.store.save();
        this.emit('changed');
        return true;
    }

    setPlayed(epId, played) {
        for (const f of this.store.data.feeds) {
            const e = f.episodes.find((x) => x.id === epId);
            if (e) { e.played = played; this.store.save(); return true; }
        }
        return false;
    }

    enclosure(feedId, epId) {
        const e = this.find(feedId)?.episodes.find((x) => x.id === epId);
        return e ? httpUrl(e.url) : null;
    }
}

module.exports = { Podcasts, parseFeed, parseDuration };
