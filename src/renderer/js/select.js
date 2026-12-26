// Which songs are selected in a song list. Click selects one; Ctrl+click adds or takes away one;
// Shift+click selects everything from the last one clicked; Ctrl+A selects the list.
// A song goes by its id, or by its place in a playlist, where it can be more than once. Long lists
// are drawn in slices as they scroll, so the selection is kept here and painted onto rows as they appear.
import { $$ } from './util.js';

const sel = { list: null, keys: new Set(), anchor: null };
const lists = {}; // list name -> { keys, ids, sig }, in the order shown
let after = null; // the places to select once the open playlist has been redrawn

const nameOf = (row) => row.closest('[data-list]')?.dataset.list;
const keyOf = (row) => row.dataset.pidx ?? row.dataset.ref.slice(row.dataset.ref.indexOf(':') + 1);
const multiList = (row) => (row.dataset.ref?.startsWith('song:') && lists[nameOf(row)] ? nameOf(row) : null);
const has = (row) => sel.list === multiList(row) && sel.keys.has(keyOf(row));

/** Paints the selection onto a list's rows (or a new slice of them). */
export function paintSel(root, name) {
    root.querySelectorAll('.row[data-ref]').forEach((r) => r.classList.toggle('sel', sel.list === name && sel.keys.has(keyOf(r))));
}

/**
 * Called whenever a song list is filled. Songs no longer in it stop being selected; a playlist whose
 * songs changed (sig) loses its selection, since its places now mean other songs.
 */
export function listFilled(name, ids, keys = ids, sig = '') {
    const changed = lists[name] && lists[name].sig !== sig;
    lists[name] = { keys, ids, sig };
    const next = after;
    after = null;
    if (sel.list !== name || !sel.keys.size) return;
    if (changed) { sel.keys = new Set(next); sel.anchor = next?.[0] ?? null; return; }
    const there = new Set(keys);
    sel.keys.forEach((k) => { if (!there.has(k)) sel.keys.delete(k); });
}

/** After moving songs in a playlist: the places they're in now. */
export const selectAfterFill = (places) => { after = places.map(String); };

export function selectRow(row, { toggle = false, range = false } = {}) {
    const name = multiList(row);
    if (!name) { // chapters, episodes: one at a time
        sel.list = null; sel.keys.clear();
        $$('.row.sel').forEach((r) => r.classList.remove('sel'));
        row.classList.add('sel');
        return;
    }
    if (sel.list !== name) { sel.list = name; sel.keys.clear(); sel.anchor = null; $$('.row.sel').forEach((r) => r.classList.remove('sel')); }
    const key = keyOf(row), { keys } = lists[name];
    const from = range && sel.anchor !== null ? keys.indexOf(sel.anchor) : -1;
    if (from >= 0) {
        const to = keys.indexOf(key);
        if (!toggle) sel.keys.clear();
        keys.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((k) => sel.keys.add(k));
    } else {
        if (!toggle) { sel.keys.clear(); sel.keys.add(key); } else if (!sel.keys.delete(key)) sel.keys.add(key);
        sel.anchor = key;
    }
    paintSel(row.closest('[data-list]'), name);
}

/** Ctrl+A. False when the list isn't one of songs. */
export function selectAll(host) {
    const name = host?.dataset.list;
    if (!lists[name]) return false;
    sel.list = name;
    sel.keys = new Set(lists[name].keys);
    paintSel(host, name);
    return true;
}

/** Drops a selection of several. False when there's nothing to drop. */
export function clearSelection() {
    const rows = $$('.row.sel');
    if (rows.length < 2) return false;
    sel.keys.clear();
    rows.forEach((r) => r.classList.remove('sel'));
    return true;
}

/** Whether the row is one of several selected. */
export const inSelection = (row) => sel.keys.size > 1 && has(row);

const picked = () => lists[sel.list].keys.map((k, i) => [k, lists[sel.list].ids[i]]).filter(([k]) => sel.keys.has(k));

/** What an action on this row is about: "songs:a,b,c" for several, or its own reference. */
export const refOf = (row) => (inSelection(row) ? `songs:${picked().map(([, id]) => id).join(',')}` : row.dataset.ref);

/** The ids of the songs selected in a list, in order. */
export const selectedIn = (name) => (sel.list === name && lists[name] ? picked().map(([, id]) => id) : []);

/** The places in the open playlist that an action on this row is about, in order. */
export const placesOf = (row) => (inSelection(row) ? picked().map(([k]) => Number(k)) : [Number(row.dataset.pidx)]);

/** For the Delete key: the selected places, whichever row has the focus, or the row's own. */
export const placesToRemove = (row) => (sel.list === multiList(row) && sel.keys.size ? picked().map(([k]) => Number(k)) : [Number(row.dataset.pidx)]);
