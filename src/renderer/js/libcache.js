// The built collection (model.js M), kept in IndexedDB so start-up can use it instead of building
// it all again. It's tagged with the main process's key for the records it was built from
// (Library.forWindow) and a fingerprint of the code that builds it; start-up passes the key to the
// main process, which says whether it still matches.
//
// localStorage holds just { key, code } of what's kept, so start-up can ask the main process
// straight away while the kept collection (several MB) is still being read.

const DB = 'metro-player', STORE = 'library', ID = 'built';
const POINTER = 'metro.library.kept';

/** A fingerprint of the code that builds the collection, so a change to it isn't hidden by what was kept. */
export async function codeKey() {
    const files = ['./model.js', './util.js'].map((f) => new URL(f, import.meta.url));
    const texts = await Promise.all(files.map((u) => fetch(u).then((r) => (r.ok ? r.text() : ''))));
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(texts.join('\0')));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** { key, code } of the kept collection, or null. */
export function keptPointer() {
    try { return JSON.parse(localStorage.getItem(POINTER) || 'null'); } catch { return null; }
}

function open() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

/** The kept collection, or null when there's none or it can't be read. */
export async function readKept() {
    try {
        const db = await open();
        try {
            return await new Promise((resolve, reject) => {
                const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(ID);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => reject(req.error);
            });
        } finally { db.close(); }
    } catch (err) {
        console.warn('[libcache] read:', err);
        return null;
    }
}

/** Keeps value (see model.js keptLibrary). The pointer is only written once the value is stored. */
export async function writeKept(value, code) {
    try { localStorage.removeItem(POINTER); } catch { /* no storage */ }
    const db = await open();
    try {
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put({ ...value, code }, ID);
            tx.oncomplete = resolve;
            tx.onerror = tx.onabort = () => reject(tx.error);
        });
    } finally { db.close(); }
    try { localStorage.setItem(POINTER, JSON.stringify({ key: value.key, code })); } catch { /* no storage */ }
}
