'use strict';
// Which network addresses are private (this computer or the network it's on). Podcast feeds from
// the internet may not send requests there, and only devices there may talk to wireless sync.
// No Electron imports, so the unit tests can load this file under plain Node.

const net = require('net');
const os = require('os');

const PRIVATE = new net.BlockList();
for (const [address, bits] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16],
]) PRIVATE.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10]]) PRIVATE.addSubnet(address, bits, 'ipv6');

/** An address as [address, 'ipv4' | 'ipv6'], without brackets, a zone ("%eth0") or an IPv4-in-IPv6 prefix; null if it isn't one. */
function parse(address) {
    let a = String(address || '').replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase();
    const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(a);
    if (mapped?.[1]) a = mapped[1];
    else if (mapped) a = [mapped[2], mapped[3]].map((h) => parseInt(h, 16)).flatMap((n) => [n >> 8, n & 255]).join('.');
    const v = net.isIP(a);
    return v ? [a, v === 4 ? 'ipv4' : 'ipv6'] : null;
}

/** True for loopback, home and office network, carrier-shared and link-local addresses. */
function isPrivateAddress(address) {
    const a = parse(address);
    return Boolean(a) && PRIVATE.check(...a);
}

/** True for an address on this computer's own networks: a private one, or one in the same subnet (IPv6 at home is often public). */
function isLocalPeer(address, ifaces = os.networkInterfaces()) {
    const a = parse(address);
    if (!a) return false;
    if (PRIVATE.check(...a)) return true;
    const own = new net.BlockList();
    for (const i of Object.values(ifaces).flat()) {
        const [ip, bits] = String(i?.cidr || '').split('/');
        const p = parse(ip);
        if (p && bits) own.addSubnet(p[0], Number(bits), p[1]);
    }
    return own.check(...a);
}

/** True when a host name is, or resolves to, a private address. resolve: (name) => its addresses. */
async function isPrivateHost(hostname, resolve) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    if (parse(host)) return isPrivateAddress(host);
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    // A name that can't be looked up here can't be connected to either (or a proxy looks it up).
    const found = await resolve(host).catch(() => []);
    return found.some(isPrivateAddress);
}

module.exports = { isPrivateAddress, isLocalPeer, isPrivateHost };
