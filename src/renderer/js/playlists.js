// Playlists, after the Zune software (PLAYLISTICON, PLAYLISTPOPUP and PLAYLISTDIALOG in
// ZuneShellResources):
//   - The playlist icon in the bottom-left corner, after the device and the disc. Drop music on
//     it to add it to the active playlist (the last one made or added to). With no active
//     playlist, the drop asks which playlist. Hold a drag over it to get a list of playlists to
//     drop on: New playlist, Now playing, the seven last changed, and the active one marked
//     "(default)", with "Additional playlists" when there are more. Click it to see the active
//     playlist.
//   - NEW PLAYLIST and RENAME PLAYLIST ask for a name; CHOOSE A PLAYLIST picks one.
// Playlists are store.playlists [{ id, name, ids, modified }]; a song can be on one more than once.
// Syncing a playlist to a device copies its songs and writes the playlist there (main process,
// playlists.js). Making playlists on the phone isn't built yet.
import { $, $$, esc, byName } from './util.js';
import { findPlaylist, itemsOf, FAVORITES } from './model.js';
import { selectAfterFill } from './select.js';
import { S, store, persist, saveSettings } from './state.js';
import { drawFooterIcon } from './footericons.js';

const MAX_IN_POPUP = 7; // Zune's MaxPlaylistsToShow
const HOVER_MS = 800; // how long a drag rests on the icon before the list opens, when there's an active playlist
const NAME_MAX = 120;

let ctx = null; // { status, refresh, showPlaylist, enqueue, playing }

/** Hooks this module up to the app: see ctx above. */
export function initPlaylists(c) {
    ctx = c;
    wireIcon($('[data-drop="playlist"]'));
    wirePopup();
    wireDialog();
    updatePlaylistIcon();
}

// ─── the list itself ────────────────────────────────────────────────────────

export const activePlaylist = () => findPlaylist(store.settings.activePlaylist) || null;

function setActive(id) {
    if (store.settings.activePlaylist === id) return;
    saveSettings({ activePlaylist: id || '' });
    updatePlaylistIcon();
}

function changed(p) {
    p.modified = Date.now();
    persist('playlists');
}

const songsIn = (items) => items.filter((i) => i.kind === 'song');

/** Every name in use but `except`'s, in lower case. Favorites' name is always taken. */
const takenNames = (except) => new Set([FAVORITES, ...store.playlists.filter((p) => p.id !== except).map((p) => p.name.toLowerCase())]);

/** Zune's unique names: "New Playlist", then "New Playlist (2)", "(3)"... */
export function uniqueName(base, except = null) {
    const names = takenNames(except);
    if (!names.has(base.toLowerCase())) return base;
    let n = 2;
    while (names.has(`${base} (${n})`.toLowerCase())) n++;
    return `${base} (${n})`;
}

/** Why a name can't be used, in Zune's words, or '' when it's fine. */
export function nameProblem(name, except = null) {
    if (!name || /[\u0000-\u001f]/.test(name)) return `The name "${name}" is not valid. Please choose a different name.`;
    if (takenNames(except).has(name.toLowerCase())) {
        return `You already have a playlist called "${name}". Choose a different name.`;
    }
    return '';
}

export function createPlaylist(name, songs = []) {
    const p = { id: 'pl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, ids: songs.map((s) => s.id), modified: 0 };
    store.playlists.push(p);
    changed(p);
    setActive(p.id);
    return p;
}

/** Adds songs to the end, repeats and all, as Zune did. The playlist becomes the active one. */
export function addToPlaylist(id, items) {
    const p = findPlaylist(id);
    if (!p) return;
    if (p.fixed) { ctx.status('Give a song a heart to add it to favorites.'); return; }
    const songs = songsIn(items);
    if (!songs.length) { ctx.status('Only songs can go on a playlist.'); return; }
    p.ids.push(...songs.map((s) => s.id));
    changed(p);
    setActive(p.id);
    ctx.status(songs.length === 1 ? `Added 1 item to ${p.name}` : `Added ${songs.length} items to ${p.name}`);
    ctx.refresh();
}

/** Takes the songs at these positions off the playlist. */
export function removeAt(id, places) {
    const p = findPlaylist(id);
    if (!p || p.fixed) return;
    const gone = new Set(places);
    const left = p.ids.filter((_, i) => !gone.has(i));
    if (left.length === p.ids.length) return;
    p.ids = left;
    changed(p);
    ctx.refresh();
}

/** Moves the songs at the positions in `from` together, so they land at `to` (all positions before the move). */
export function moveTo(id, from, to) {
    const p = findPlaylist(id);
    if (!p || p.fixed || !from.length) return;
    const moving = new Set(from);
    const rest = p.ids.filter((_, i) => !moving.has(i));
    const at = Math.max(0, to - from.filter((i) => i < to).length);
    const ids = rest.toSpliced(at, 0, ...p.ids.filter((_, i) => moving.has(i)));
    if (ids.every((x, i) => x === p.ids[i])) return;
    p.ids = ids;
    selectAfterFill(from.map((_, i) => at + i));
    changed(p);
    ctx.refresh();
}

/** Zune's "Remove duplicates": keeps the first of each song. */
export function removeDuplicates(id) {
    const p = findPlaylist(id);
    if (!p || p.fixed) return;
    const seen = new Set();
    const before = p.ids.length;
    p.ids = p.ids.filter((x) => !seen.has(x) && seen.add(x));
    if (p.ids.length === before) return;
    changed(p);
    ctx.refresh();
}

export function deletePlaylist(id) {
    const p = findPlaylist(id);
    if (!p || p.fixed) return;
    store.playlists = store.playlists.filter((x) => x !== p);
    persist('playlists');
    if (store.settings.activePlaylist === id) setActive('');
    if (S.playlist === id) S.playlist = null;
    ctx.refresh(true);
}

/** What a playlist reference stands for when it's synced: [{ id, name, ids }], or [] for anything else (favorites included). */
export function playlistsOf(ref) {
    if (!ref?.startsWith('playlist:')) return [];
    const p = findPlaylist(ref.slice('playlist:'.length));
    return p && !p.fixed ? [{ id: p.id, name: p.name, ids: itemsOf(ref).map((s) => s.id) }] : [];
}

// ─── the icon ───────────────────────────────────────────────────────────────

/** The icon is filled while there's an active playlist. */
export function updatePlaylistIcon() {
    const el = $('[data-drop="playlist"]');
    if (!el || !ctx) return;
    const a = activePlaylist();
    drawFooterIcon(el, 'playlist', Boolean(a));
    const label = a ? `Active playlist is ${a.name}` : 'Playlists';
    el.title = label;
    el.setAttribute('aria-label', label);
}

const hasRef = (e) => e.dataTransfer?.types.includes('application/x-metro-ref');
let hoverTimer = null;
let leaveTimer = null;

function wireIcon(el) {
    el.insertAdjacentHTML('afterbegin', '<i class="zi" aria-hidden="true"></i>');
    el.addEventListener('click', () => {
        closePlPop();
        ctx.showPlaylist(activePlaylist()?.id || null);
    });
    el.addEventListener('dragenter', (e) => {
        if (!hasRef(e)) return;
        clearTimeout(leaveTimer);
        if ($('#plpop').hidden && !hoverTimer) hoverTimer = setTimeout(() => { hoverTimer = null; openPlPop(el); }, activePlaylist() ? HOVER_MS : 0);
    });
    el.addEventListener('dragover', (e) => {
        if (!hasRef(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        el.classList.add('over');
        const a = activePlaylist();
        ctx.status(a ? `add to ${a.name}` : 'Drag items to playlist', { hold: 0 });
    });
    el.addEventListener('dragleave', (e) => {
        if (el.contains(e.relatedTarget)) return;
        el.classList.remove('over');
        clearTimeout(hoverTimer); hoverTimer = null;
        leaveSoon();
    });
    el.addEventListener('drop', (e) => {
        e.preventDefault();
        el.classList.remove('over');
        clearTimeout(hoverTimer); hoverTimer = null;
        closePlPop();
        const ref = e.dataTransfer.getData('application/x-metro-ref');
        if (!ref) return;
        const a = activePlaylist();
        if (a) { if (ref !== `playlist:${a.id}`) addToPlaylist(a.id, itemsOf(ref)); } else openChooseDialog(itemsOf(ref));
    });
}

// ─── the list of playlists over the icon, while dragging ────────────────────

function popRows() {
    const a = activePlaylist();
    const rows = [['new', 'New playlist']];
    if (ctx.playing()) rows.push(['np', 'Now playing']);
    const others = store.playlists.filter((p) => p !== a).sort((x, y) => (x.modified || 0) - (y.modified || 0));
    const room = MAX_IN_POPUP - (a ? 1 : 0);
    const shown = others.slice(Math.max(0, others.length - room));
    if (shown.length || a) rows.push('-');
    if (shown.length < others.length) rows.push(['more', 'Additional playlists']);
    for (const p of shown) rows.push([`pl:${p.id}`, p.name]);
    if (a) { if (shown.length) rows.push('-'); rows.push([`pl:${a.id}`, `${a.name} (default)`]); }
    return rows;
}

function openPlPop(anchor) {
    const p = $('#plpop');
    p.innerHTML = popRows().map((r) => (r === '-' ? '<hr>' : `<div class="plp-i" data-plp="${esc(r[0])}">${esc(r[1])}</div>`)).join('');
    p.hidden = false;
    const r = anchor.getBoundingClientRect();
    p.style.left = `${Math.max(6, Math.min(r.left - 5, innerWidth - p.offsetWidth - 6))}px`;
    p.style.top = `${Math.max(6, r.top - p.offsetHeight + 12)}px`;
}

export function closePlPop() {
    clearTimeout(leaveTimer);
    const p = $('#plpop');
    if (p) p.hidden = true;
}

/** The list stays while the drag moves between the icon and it. */
function leaveSoon() {
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(closePlPop, 250);
}

function wirePopup() {
    const p = $('#plpop');
    p.addEventListener('dragover', (e) => {
        const row = e.target.closest('[data-plp]');
        if (!hasRef(e)) return;
        clearTimeout(leaveTimer);
        e.preventDefault();
        e.dataTransfer.dropEffect = row ? 'copy' : 'none';
        $$('.plp-i.on', p).forEach((x) => x !== row && x.classList.remove('on'));
        row?.classList.add('on');
    });
    p.addEventListener('dragleave', (e) => { if (!p.contains(e.relatedTarget)) leaveSoon(); });
    p.addEventListener('drop', (e) => {
        e.preventDefault();
        const row = e.target.closest('[data-plp]');
        closePlPop();
        const ref = e.dataTransfer.getData('application/x-metro-ref');
        if (!row || !ref) return;
        const what = row.dataset.plp, items = itemsOf(ref);
        if (what === 'new') openNameDialog({ items });
        else if (what === 'np') ctx.enqueue(items);
        else if (what === 'more') openChooseDialog(items);
        else if (what.startsWith('pl:') && ref !== `playlist:${what.slice(3)}`) addToPlaylist(what.slice(3), items);
    });
    document.addEventListener('dragend', closePlPop);
}

// ─── dialogs ────────────────────────────────────────────────────────────────
// Zune's dark dialogs: a black box with the energy bar, a title in capitals, OK and CANCEL.

let onOk = null;
let lastFocus = null;

function openDialog(title, body, buttons, ok) {
    lastFocus = document.activeElement;
    const d = $('#zdlg');
    d.innerHTML = `<div class="zd-box" role="document"><i class="zd-bar" aria-hidden="true"></i><h2 id="zdTitle">${esc(title)}</h2><div class="zd-body">${body}</div>
      <div class="zd-foot">${buttons.map(([act, label]) => `<button class="zd-btn" data-zd="${act}">${esc(label)}</button>`).join('')}</div></div>`;
    d.hidden = false;
    onOk = ok;
    (d.querySelector('input') || d.querySelector('[data-zd="ok"]'))?.focus();
    d.querySelector('input')?.select();
}

export function closeDialog() {
    const d = $('#zdlg');
    if (d.hidden) return false;
    d.hidden = true;
    d.innerHTML = '';
    onOk = null;
    lastFocus?.focus?.();
    return true;
}

const dialogOpen = () => !$('#zdlg').hidden;

function wireDialog() {
    const d = $('#zdlg');
    d.addEventListener('click', (e) => {
        const b = e.target.closest('[data-zd]');
        if (!b) return;
        const what = b.dataset.zd;
        if (what === 'cancel') closeDialog();
        else if (what === 'ok') onOk?.();
        else if (what === 'new') { const items = chooseItems; closeDialog(); openNameDialog({ items }); }
    });
    d.addEventListener('dblclick', (e) => { if (e.target.closest('.zd-pl')) onOk?.(); });
    d.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDialog(); }
        else if (e.key === 'Enter' && !e.target.closest('[data-zd]')) { e.preventDefault(); onOk?.(); }
        else if (e.key === 'Tab') {
            // Keep focus inside the dialog.
            const f = $$('input,button:not([disabled]),[tabindex="0"]', d);
            const i = f.indexOf(document.activeElement);
            if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1).focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
        } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target.closest('.zd-list')) {
            e.preventDefault();
            const rows = $$('.zd-pl', d);
            const i = rows.indexOf(e.target.closest('.zd-pl'));
            rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.click();
        }
    });
    d.addEventListener('click', (e) => {
        const row = e.target.closest('.zd-pl');
        if (!row) return;
        $$('.zd-pl', d).forEach((r) => r.setAttribute('aria-selected', r === row));
        row.focus();
        d.querySelector('[data-zd="ok"]').disabled = false;
    });
}

const OK_CANCEL = [['ok', 'OK'], ['cancel', 'CANCEL']];

/**
 * NEW PLAYLIST (or RENAME PLAYLIST with `rename`): asks for a name. items: songs to put on the
 * new playlist. navigate: show the playlist afterwards. typed: a name already tried that can't be used.
 */
export function openNameDialog({ items = [], rename = null, navigate = false, typed = null } = {}) {
    const p = rename && findPlaylist(rename);
    if (p?.fixed) return;
    const value = typed ?? (p ? p.name : uniqueName('New Playlist'));
    openDialog(p ? 'RENAME PLAYLIST' : 'NEW PLAYLIST',
        `<label class="zd-field"><span class="sr">Playlist name</span><input type="text" maxlength="${NAME_MAX}" spellcheck="false" value="${esc(value)}" aria-label="Playlist name"></label><p class="zd-err" hidden></p>`,
        OK_CANCEL,
        () => {
            const input = $('#zdlg input');
            const name = input.value.trim();
            const problem = nameProblem(name, p?.id);
            if (problem) {
                const err = $('#zdlg .zd-err');
                err.textContent = problem;
                err.hidden = false;
                input.focus(); input.select();
                return;
            }
            closeDialog();
            if (p) { p.name = name; changed(p); updatePlaylistIcon(); ctx.refresh(); return; }
            const songs = songsIn(items);
            const made = createPlaylist(name, songs);
            if (songs.length) ctx.status(songs.length === 1 ? `Added 1 item to ${name}` : `Added ${songs.length} items to ${name}`);
            if (navigate) ctx.showPlaylist(made.id); else ctx.refresh();
        });
    if (typed !== null) onOk(); // shows why
}

/**
 * Renames a playlist in place in the list, as Zune did (PlaylistEditCell). RENAME PLAYLIST opens only
 * when the name can't be used, or when the list isn't on screen.
 */
export function renamePlaylist(id) {
    const p = findPlaylist(id);
    if (!p || p.fixed) return;
    const row = $$('#plList [data-playlist]').find((el) => el.dataset.playlist === id);
    if (!row) { openNameDialog({ rename: id }); return; }
    const box = document.createElement('div');
    box.className = `${row.className} editing`;
    box.innerHTML = `<input type="text" maxlength="${NAME_MAX}" spellcheck="false" aria-label="Playlist name" value="${esc(p.name)}">`;
    const input = box.firstElementChild;
    let done = false;
    const finish = (save, refocus) => {
        if (done) return;
        done = true;
        const name = input.value.trim();
        if (box.isConnected) box.replaceWith(row);
        if (refocus) row.focus();
        if (!save || !name || name === p.name) return;
        if (nameProblem(name, id)) { openNameDialog({ rename: id, typed: name }); return; }
        p.name = name;
        changed(p);
        updatePlaylistIcon();
        ctx.refresh();
    };
    input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(true, true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false, true); }
    });
    input.addEventListener('blur', () => finish(true, false));
    row.replaceWith(box);
    input.focus();
    input.select();
}

/** Zune's PLAYLIST SEQUENCE: songs can only be moved while the list is in song-number order. */
export function openSequenceDialog(yes) {
    openDialog('PLAYLIST SEQUENCE', '<p>To change the list order, sort by song number. Do you want to sort by song number now?</p>',
        [['ok', 'YES'], ['cancel', 'NO']], () => { closeDialog(); yes(); });
}

let chooseItems = [];

/** CHOOSE A PLAYLIST: where dropped music goes when there's no active playlist, or from "Additional playlists". */
export function openChooseDialog(items) {
    chooseItems = items;
    const pls = store.playlists.slice().sort((a, b) => byName(a.name, b.name));
    const rows = pls.map((p) => `<div class="zd-pl" role="option" tabindex="0" aria-selected="false" data-id="${esc(p.id)}">${esc(p.name)}</div>`).join('');
    openDialog('CHOOSE A PLAYLIST',
        `<p class="zd-label">Select playlist:</p><div class="zd-list" role="listbox" aria-label="Playlists">${rows}</div>`,
        [['ok', 'OK'], ['cancel', 'CANCEL'], ['new', 'NEW PLAYLIST']],
        () => {
            const sel = $('#zdlg .zd-pl[aria-selected="true"]');
            if (!sel) return;
            closeDialog();
            addToPlaylist(sel.dataset.id, chooseItems);
        });
    $('#zdlg [data-zd="ok"]').disabled = true;
    $('#zdlg .zd-pl')?.focus();
}

/** Asks before deleting a playlist. The songs stay in the collection. */
export function openDeleteDialog(id) {
    const p = findPlaylist(id);
    if (!p || p.fixed) return;
    openDialog('DELETE', `<p>Are you sure you want to delete "${esc(p.name)}"?</p>`, OK_CANCEL, () => { closeDialog(); deletePlaylist(id); });
}

/** Asks before deleting songs from a device. what: a title in quotes, or "12 songs". */
export function openDeviceDeleteDialog(what, device, yes) {
    openDialog('DELETE', `<p>Are you sure you want to delete ${esc(what)} from ${esc(device)}?</p>`, OK_CANCEL, () => { closeDialog(); yes(); });
}

export { dialogOpen };
