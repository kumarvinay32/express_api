'use strict';

const crypto = require('crypto');

const ENC_REQ_CONTENT_TYPE = 'application/vnd.dbproxy.enc+bin';
const ENC_RES_CONTENT_TYPE = 'application/vnd.dbproxy.enc-stream+bin';
const TOKEN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const REQ_IV = Buffer.from('req\0\0\0\0\0\0\0\0\0', 'ascii');
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MIN_SECRET_LENGTH = 32;
const warnedWeakTokenIds = new Set();

const sha256Hex = (bufOrStr) => crypto.createHash('sha256').update(bufOrStr).digest('hex');

const parseCompoundToken = (rawToken) => {
    if (typeof rawToken !== 'string') {
        return null;
    }
    const dotIdx = rawToken.indexOf('.');
    if (dotIdx <= 0 || dotIdx === rawToken.length - 1) {
        return null;
    }
    const tokenId = rawToken.slice(0, dotIdx);
    const secret = rawToken.slice(dotIdx + 1);
    if (!TOKEN_ID_RE.test(tokenId) || !secret) {
        return null;
    }
    if (secret.length < MIN_SECRET_LENGTH && !warnedWeakTokenIds.has(tokenId) && warnedWeakTokenIds.size < 100) {
        warnedWeakTokenIds.add(tokenId);
        process.emitWarning(
            `Proxy token "${tokenId}" uses a secret shorter than ${MIN_SECRET_LENGTH} characters. Use at least 32 random characters.`,
            'SecurityWarning'
        );
    }
    return { tokenId, secret };
};

const deriveRequestKeys = (secret, nonceBuf) => {
    const ikm = Buffer.from(secret, 'utf8');
    const reqKey = Buffer.from(crypto.hkdfSync('sha256', ikm, nonceBuf, Buffer.from('db-proxy-v1-req', 'utf8'), 32));
    const resKey = Buffer.from(crypto.hkdfSync('sha256', ikm, nonceBuf, Buffer.from('db-proxy-v1-res', 'utf8'), 32));
    return { reqKey, resKey };
};

const reqAad = (method, pathname, tsStr, nonceHex) =>
    Buffer.from(`v1\n${method.toUpperCase()}\n${pathname}\n${tsStr}\n${nonceHex}\nreq`, 'utf8');

const resAad = (pathname, tsStr, nonceHex, frameSeq, isFinal) =>
    Buffer.from(`v1\n${pathname}\n${tsStr}\n${nonceHex}\nres\n${frameSeq}\n${isFinal ? 1 : 0}`, 'utf8');

const resIv = (frameSeq) => {
    const iv = Buffer.allocUnsafe(12);
    iv.write('res\0', 0, 4, 'ascii');
    iv.writeBigUInt64BE(BigInt(frameSeq), 4);
    return iv;
};

/**
 * Build encrypted binary payload + dynamic Bearer HMAC-SHA256 header
 * for a single proxy HTTP request.
 */
const sealProxyRequest = ({ compoundToken, method, pathname, bodyObj, nowMs = Date.now(), nonceBuf = null }) => {
    const parsed = parseCompoundToken(compoundToken);
    if (!parsed) {
        throw new Error('Proxy token must be in "<tokenId>.<secret>" format.');
    }
    const nonce = nonceBuf || crypto.randomBytes(16);
    const nonceHex = nonce.toString('hex');
    const tsStr = String(Math.floor(nowMs / 1000));
    const { reqKey, resKey } = deriveRequestKeys(parsed.secret, nonce);

    const plaintext = Buffer.from(
        JSON.stringify(bodyObj ?? {}, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
        'utf8'
    );
    const cipher = crypto.createCipheriv('aes-256-gcm', reqKey, REQ_IV);
    cipher.setAAD(reqAad(method, pathname, tsStr, nonceHex));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const body = Buffer.concat([REQ_IV, authTag, ciphertext]);

    const bodyHash = sha256Hex(body);
    const canonical = `v1\n${method.toUpperCase()}\n${pathname}\n${tsStr}\n${nonceHex}\n${bodyHash}`;
    const sig = crypto.createHmac('sha256', parsed.secret).update(canonical, 'utf8').digest('base64url');
    const authorization = `Bearer v1.${parsed.tokenId}.${tsStr}.${nonceHex}.${sig}`;

    return {
        authorization,
        body,
        resKey,
        tsStr,
        nonceHex,
        pathname,
    };
};

/**
 * Incremental binary frame decryptor for `application/vnd.dbproxy.enc-stream+bin`.
 * Frame layout: [1B flags (0x00=data, 0x01=final)][4B uint32 BE len][16B tag][ciphertext]
 */
const createFrameDecryptor = ({ resKey, pathname, tsStr, nonceHex, onPlaintext }) => {
    let buffered = Buffer.alloc(0);
    let frameSeq = 0;
    let sawFinal = false;

    const push = (chunk) => {
        if (sawFinal) {
            if (chunk && chunk.length > 0) {
                throw new Error('Unexpected trailing bytes after final encrypted frame.');
            }
            return;
        }
        buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);

        while (buffered.length >= 21) {
            const flags = buffered.readUInt8(0);
            if (flags !== 0 && flags !== 1) {
                throw new Error('Invalid encrypted frame flags.');
            }
            const ciphertextLen = buffered.readUInt32BE(1);
            if (ciphertextLen > MAX_FRAME_BYTES) {
                throw new Error('Encrypted frame exceeds maximum allowed size.');
            }
            const totalLen = 21 + ciphertextLen;
            if (buffered.length < totalLen) {
                break;
            }
            const authTag = buffered.subarray(5, 21);
            const ciphertext = buffered.subarray(21, totalLen);
            buffered = buffered.length === totalLen ? Buffer.alloc(0) : buffered.subarray(totalLen);

            const isFinal = flags === 1;
            const decipher = crypto.createDecipheriv('aes-256-gcm', resKey, resIv(frameSeq));
            decipher.setAAD(resAad(pathname, tsStr, nonceHex, frameSeq, isFinal));
            decipher.setAuthTag(authTag);
            const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
            frameSeq += 1;

            onPlaintext(plaintext, isFinal);
            if (isFinal) {
                sawFinal = true;
                if (buffered.length > 0) {
                    throw new Error('Unexpected trailing bytes after final encrypted frame.');
                }
                break;
            }
        }
    };

    const end = () => {
        if (buffered.length > 0) {
            throw new Error('Truncated encrypted response frame.');
        }
        if (!sawFinal) {
            throw new Error('Encrypted response stream ended without final terminator frame.');
        }
    };

    return { push, end, isComplete: () => sawFinal };
};

module.exports = {
    ENC_REQ_CONTENT_TYPE,
    ENC_RES_CONTENT_TYPE,
    TOKEN_ID_RE,
    REQ_IV,
    MAX_FRAME_BYTES,
    sha256Hex,
    parseCompoundToken,
    deriveRequestKeys,
    sealProxyRequest,
    createFrameDecryptor,
};
