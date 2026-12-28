// Social: your listening stats. Listening time is recorded by player.js into
// store.stats (seconds); play counts and ratings come from the same store.
import { esc, plural, dayKey, dateLabel } from './util.js';
import { M, get, NO_GENRE } from './model.js';
import { store, normalizeStats } from './state.js';
import { img } from './views.js';

const DAY = 86400000;
const WEEK = [1, 2, 3, 4, 5, 6, 0]; // Monday first
const WEEKDAY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** 12 hr 40 min · 40 min · 45 sec */
function hm(sec) {
    sec = Math.round(sec || 0);
    if (sec < 60) return sec ? `${sec} sec` : '0 min';
    const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    return h ? `${h.toLocaleString()} hr ${m} min` : `${m} min`;
}

/** Collection length: switches to days past two days. */
function longDur(sec) {
    const h = sec / 3600;
    if (h < 48) return hm(sec);
    return `${Math.floor(h / 24)} days ${Math.round(h % 24)} hr`;
}

const hourLabel = (h) => (h === 0 ? '12 am' : h < 12 ? `${h} am` : h === 12 ? '12 pm' : `${h - 12} pm`);

function niceMax(v) {
    if (v <= 0) return 0;
    const e = 10 ** Math.floor(Math.log10(v));
    for (const f of [1, 2, 2.5, 5, 10]) if (f * e >= v) return f * e;
    return 10 * e;
}

function streaks(days) {
    const keys = Object.keys(days).filter((k) => days[k] >= 60).sort();
    let longest = 0, run = 0, prev = null;
    for (const k of keys) {
        const t = Date.parse(`${k}T12:00:00`);
        run = prev !== null && Math.round((t - prev) / DAY) === 1 ? run + 1 : 1;
        longest = Math.max(longest, run);
        prev = t;
    }
    const last = keys[keys.length - 1];
    const live = last === dayKey() || last === dayKey(new Date(Date.now() - DAY));
    return { longest, current: live ? run : 0, active: keys.length };
}

/** Single-series column chart, values in seconds, drawn in minutes. */
function columns(values, labels, tip) {
    const mins = values.map((v) => v / 60);
    const top = niceMax(Math.max(...mins));
    const fmtTop = top >= 1 ? `${top.toLocaleString()} min` : `${Math.round(top * 60)} sec`;
    const cols = values.map((v, i) => {
        const pct = top ? (v / 60 / top) * 100 : 0;
        const t = tip(i, v);
        return `<div class="col" data-tip="${esc(t)}" aria-label="${esc(t)}" role="img"><i style="height:${pct.toFixed(2)}%"></i></div>`;
    }).join('');
    return `<div class="chart">
      <div class="chart-y"><span>${top ? fmtTop : ''}</span><span>0</span></div>
      <div class="chart-plot"><div class="cols">${cols}</div></div>
      <div class="chart-x">${labels.map((l) => `<span>${esc(l)}</span>`).join('')}</div>
    </div>`;
}

/** Ranked list with a magnitude bar under each name. */
function ranked(rows, empty) {
    if (!rows.length) return `<p class="empty">${empty}</p>`;
    const max = Math.max(...rows.map((r) => r.value)) || 1;
    return `<ol class="ranks">${rows.map((r, i) => `<li class="rank" ${r.ref ? `data-ref="${esc(r.ref)}" draggable="true"` : ''} data-tip="${esc(`${r.name}: ${r.valueText}`)}">
      <span class="rk">${i + 1}</span>${r.art ? img(r.art) : ''}
      <span class="rk-main"><b>${esc(r.name)}</b>${r.sub ? `<span>${esc(r.sub)}</span>` : ''}<span class="rk-bar"><i style="width:${((r.value / max) * 100).toFixed(1)}%"></i></span></span>
      <span class="rk-val">${esc(r.valueText)}</span></li>`).join('')}</ol>`;
}

function section(title, body, cls = '') {
    return `<section class="st-sec ${cls}"><h3>${title}</h3>${body}</section>`;
}

export function viewStats(v) {
    const s = store.stats = normalizeStats(store.stats);
    const plays = store.playCounts;
    const playsOf = (id) => plays[id] || 0;
    const timeOf = (id) => s.songs[id] || 0;

    // per artist / album / genre
    const artists = new Map(), albums = new Map(), genres = new Map();
    const touched = new Set();
    for (const id of new Set([...Object.keys(plays), ...Object.keys(s.songs)])) {
        const song = get(id);
        if (!song || song.kind !== 'song') continue;
        touched.add(song);
        const t = timeOf(id), n = playsOf(id);
        const a = artists.get(song.artist) || { time: 0, plays: 0 };
        a.time += t; a.plays += n; artists.set(song.artist, a);
        const al = albums.get(song.album) || { time: 0, plays: 0 };
        al.time += t; al.plays += n; albums.set(song.album, al);
        // Listening counts in full for each of a song's genres.
        for (const g of song.genres) if (g.name !== NO_GENRE) genres.set(g.name, (genres.get(g.name) || 0) + (t || n * song.len));
    }
    const totalPlays = Object.values(plays).reduce((a, b) => a + b, 0);
    const hasData = s.total >= 30 || totalPlays > 0;
    const byTime = [...artists.values()].some((a) => a.time > 0);
    const valueText = (o) => [o.time ? hm(o.time) : '', o.plays ? plural(o.plays, 'play') : ''].filter(Boolean).join('  ·  ') || '0 min';

    // collection facts
    const colLen = M.songs.reduce((t, x) => t + x.len, 0);
    const liked = Object.values(store.ratings).filter((r) => r > 0).length;
    const disliked = Object.values(store.ratings).filter((r) => r < 0).length;
    const playedShare = M.songs.length ? Math.round((touched.size / M.songs.length) * 100) : 0;
    const facts = [
        ['songs', M.songs.length.toLocaleString()],
        ['albums', M.albums.length.toLocaleString()],
        ['artists', M.artists.length.toLocaleString()],
        ['total length', longDur(colLen)],
        ['songs played', `${touched.size.toLocaleString()} (${playedShare}%)`],
        ['never played', Math.max(0, M.songs.length - touched.size).toLocaleString()],
        ['songs you like', liked.toLocaleString()],
        ['songs you don’t like', disliked.toLocaleString()],
        ['played to the end', s.finished.toLocaleString()],
        ['skipped in the first 30 sec', s.skips.toLocaleString()],
        ['podcast listening', hm(s.kinds.episode)],
        ['video watching', hm(s.kinds.video)],
        ['podcast subscriptions', M.podcasts.length.toLocaleString()],
        ['recording since', s.first ? dateLabel(s.first) : 'your next play'],
    ];
    const factsHtml = `<dl class="facts">${facts.map(([k, val]) => `<div><dt>${k}</dt><dd>${esc(val)}</dd></div>`).join('')}</dl>`;

    if (!hasData) {
        v.innerHTML = `<div class="stats"><div class="hero"><h2>no stats yet</h2><p>Play some music and your listening stats show up here: time listened, top artists, albums and songs, and when you listen most.</p></div>${section('your collection', factsHtml)}</div>`;
        return;
    }

    // headline tiles
    const st = streaks(s.days);
    const daysSince = s.first ? Math.max(1, Math.min(30, Math.ceil((Date.now() - s.first) / DAY))) : 1;
    const last30 = Array.from({ length: 30 }, (_, i) => {
        const d = new Date(Date.now() - (29 - i) * DAY);
        return { d, v: s.days[dayKey(d)] || 0 };
    });
    const avg = last30.reduce((t, x) => t + x.v, 0) / daysSince;
    const peakHour = s.hours.indexOf(Math.max(...s.hours));
    const peakDay = s.weekdays.indexOf(Math.max(...s.weekdays));
    const tiles = [
        [hm(s.total), 'listening time'],
        [totalPlays.toLocaleString(), plural(totalPlays, 'play').replace(/^[\d,]+ /, '')],
        [touched.size.toLocaleString(), `songs played, of ${M.songs.length.toLocaleString()}`],
        [artists.size.toLocaleString(), `artists played, of ${M.artists.length.toLocaleString()}`],
        [hm(avg), 'a day, last 30 days'],
        [s.total ? hourLabel(peakHour) : '–', 'your busiest hour'],
        [s.total ? WEEKDAY[peakDay] : '–', 'your busiest day'],
        [plural(st.current, 'day'), `current streak, longest ${plural(st.longest, 'day')}`],
    ];
    const tilesHtml = `<div class="tiles">${tiles.map(([val, label]) => `<div><b>${esc(val)}</b><span>${esc(label)}</span></div>`).join('')}</div>`;

    // charts
    const dailyChart = columns(
        last30.map((x) => x.v),
        last30.map((x, i) => (i % 7 === 0 ? x.d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '')),
        (i, val) => `${last30[i].d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}: ${hm(val)}`,
    );
    const hourChart = columns(s.hours, s.hours.map((_, h) => (h % 6 === 0 ? hourLabel(h) : '')), (h, val) => `${hourLabel(h)} to ${hourLabel((h + 1) % 24)}: ${hm(val)}`);
    const weekChart = columns(WEEK.map((d) => s.weekdays[d]), WEEK.map((d) => WEEKDAY[d]), (i, val) => `${WEEKDAY[WEEK[i]]}: ${hm(val)}`);

    // rankings
    const sortBy = (a, b) => (byTime ? b[1].time - a[1].time : 0) || b[1].plays - a[1].plays;
    const topArtists = [...artists].sort(sortBy).slice(0, 10).map(([ar, o]) => ({ ref: `artist:${ar.id}`, art: ar, name: ar.name, sub: ar.genre, value: byTime ? o.time : o.plays, valueText: valueText(o) }));
    const topAlbums = [...albums].sort(sortBy).slice(0, 10).map(([al, o]) => ({ ref: `album:${al.id}`, art: al, name: al.title, sub: al.artist.name, value: byTime ? o.time : o.plays, valueText: valueText(o) }));
    const topSongs = [...touched].map((x) => [x, { time: timeOf(x.id), plays: playsOf(x.id) }])
        .sort((a, b) => b[1].plays - a[1].plays || b[1].time - a[1].time).slice(0, 10)
        .map(([x, o]) => ({ ref: `song:${x.id}`, name: x.title, sub: x.who, value: o.plays || o.time, valueText: valueText(o) }));
    const topGenres = [...genres].sort((a, b) => b[1] - a[1]).slice(0, 8)
        .map(([g, t]) => ({ name: g, value: t, valueText: hm(t) }));
    const recent = store.history.map(get).filter(Boolean).slice(0, 8)
        .map((al) => ({ ref: `album:${al.id}`, art: al, name: al.title, sub: al.artist.name, value: 0, valueText: '' }));

    v.innerHTML = `<div class="stats">
      ${tilesHtml}
      ${section('last 30 days', dailyChart, 'wide')}
      <div class="sgrid">
        ${section('time of day', hourChart)}
        ${section('day of the week', weekChart)}
      </div>
      <div class="sgrid three">
        ${section('top artists', ranked(topArtists, 'Artists you play show up here.'))}
        ${section('top albums', ranked(topAlbums, 'Albums you play show up here.'))}
        ${section('top songs', ranked(topSongs, 'Songs you play show up here.'))}
      </div>
      <div class="sgrid three">
        ${section('genres', ranked(topGenres, 'Genres come from your songs’ tags. None of the songs you’ve played have one.'))}
        ${section('your collection', factsHtml)}
        ${section('recently played', recent.length ? `<ol class="ranks plain">${recent.map((r) => `<li class="rank" data-ref="${esc(r.ref)}" draggable="true">${img(r.art)}<span class="rk-main"><b>${esc(r.name)}</b><span>${esc(r.sub)}</span></span></li>`).join('')}</ol>` : '<p class="empty">Albums you play show up here.</p>')}
      </div>
    </div>`;
}
