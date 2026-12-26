'use strict';
// A self-signed TLS certificate made with Node's own crypto, so wireless sync
// needs no certificate library. Nobody checks it against a certificate
// authority: phones pin its SHA-256 fingerprint when they pair (see wireless.js),
// so all it has to be is a well-formed X.509 v3 certificate for an EC P-256 key.

const crypto = require('crypto');

// ─── just enough DER ────────────────────────────────────────────────────────

function len(n) {
    if (n < 0x80) return Buffer.from([n]);
    const bytes = [];
    for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const tlv = (tag, ...parts) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
const explicit = (n, ...parts) => tlv(0xa0 + n, ...parts);
const utf8 = (s) => tlv(0x0c, Buffer.from(s, 'utf8'));
const bitString = (buf) => tlv(0x03, Buffer.from([0]), buf);
const octets = (buf) => tlv(0x04, buf);
const bool = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0]));

function int(buf) {
    let b = Buffer.from(buf);
    while (b.length > 1 && b[0] === 0 && b[1] < 0x80) b = b.subarray(1);
    if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]); // keep it positive
    return tlv(0x02, b);
}

function oid(dotted) {
    const [a, b, ...rest] = dotted.split('.').map(Number);
    const out = [40 * a + b];
    for (const n of rest) {
        const chunk = [n & 0x7f];
        for (let v = n >>> 7; v > 0; v >>>= 7) chunk.unshift((v & 0x7f) | 0x80);
        out.push(...chunk);
    }
    return tlv(0x06, Buffer.from(out));
}

/** UTCTime up to 2049, GeneralizedTime after, as RFC 5280 asks. */
function time(d) {
    const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'; // YYYYMMDDHHMMSSZ
    return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(iso.slice(2))) : tlv(0x18, Buffer.from(iso));
}

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));
const name = (cn) => seq(set(seq(oid('2.5.4.3'), utf8(cn))));

// ─── certificate ────────────────────────────────────────────────────────────

/**
 * A new P-256 key and a self-signed certificate for it, both PEM.
 * @param {{ commonName?: string, years?: number, now?: Date }} [opts]
 */
function makeSelfSigned({ commonName = 'Metro Player', years = 20, now = new Date() } = {}) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const serial = crypto.randomBytes(16);
    serial[0] &= 0x7f;
    const notBefore = new Date(now.getTime() - 24 * 3600 * 1000); // a day early, for clocks that are behind
    const notAfter = new Date(now);
    notAfter.setUTCFullYear(notAfter.getUTCFullYear() + years);
    const basicConstraints = seq(oid('2.5.29.19'), bool(true), octets(seq())); // critical, not a CA
    const tbs = seq(
        explicit(0, int(Buffer.from([2]))), // v3
        int(serial),
        ECDSA_SHA256,
        name(commonName),
        seq(time(notBefore), time(notAfter)),
        name(commonName),
        publicKey.export({ type: 'spki', format: 'der' }),
        explicit(3, seq(basicConstraints)),
    );
    const signature = crypto.sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' });
    const der = seq(tbs, ECDSA_SHA256, bitString(signature));
    return {
        key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        cert: toPem(der, 'CERTIFICATE'),
    };
}

function toPem(der, label) {
    const b64 = der.toString('base64').match(/.{1,64}/g).join('\n');
    return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

/** SHA-256 of a certificate's DER bytes, as lowercase hex. Accepts DER or PEM. */
function fingerprint(cert) {
    const der = Buffer.isBuffer(cert) ? cert : new crypto.X509Certificate(cert).raw;
    return crypto.createHash('sha256').update(der).digest('hex');
}

module.exports = { makeSelfSigned, fingerprint };
