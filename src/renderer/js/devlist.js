// One entry per real device. A USB slot (a folder on a player or phone) and a phone paired for
// Wi-Fi sync are the same device when they're linked (see Devices.autoLink in the main process).
import { S } from './state.js';

export const USB_SLOTS = ['device', 'phone'];
export const isWifi = (key) => key.startsWith('wifi:');

/**
 * usb: { slot: deviceInfo }, wl: wireless info. Sets S.devs to
 * [{ key, kind: 'device' | 'phone', name, usb: deviceInfo | null, wifi: phone | null, screen }].
 * screen: what a paired phone said its screen is like (kept while wireless sync is off), or null.
 */
export function buildDevices(usb, wl) {
    const phones = wl?.enabled ? wl.phones : [];
    const linked = new Set();
    const devs = [];
    for (const slot of USB_SLOTS) {
        const u = usb[slot];
        if (!u?.configured) continue;
        if (u.wifi) linked.add(u.wifi);
        const ph = u.wifi ? phones.find((p) => p.id === u.wifi) || null : null;
        const screen = (u.wifi && wl?.phones?.find((p) => p.id === u.wifi)?.screen) || null;
        devs.push({ key: slot, kind: ph || slot === 'phone' || /mtp:/.test(u.path) ? 'phone' : 'device', name: ph?.name || u.name, usb: u, wifi: ph, screen });
    }
    for (const p of phones) if (!linked.has(p.id)) devs.push({ key: `wifi:${p.id}`, kind: 'phone', name: p.name, usb: null, wifi: p, screen: p.screen || null });
    S.devs = devs;
    return devs;
}

export const devOf = (key) => S.devs.find((d) => d.key === key) || null;

/** 'USB', 'WiFi' or '' (not connected). USB wins when it's both. */
export const connOf = (d) => (d?.usb?.connected ? 'USB' : d?.wifi?.connected ? 'WiFi' : '');
