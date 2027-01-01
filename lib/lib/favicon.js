'use strict';

const fs = require('fs');
const crypto = require('crypto');

const maxAge = 60 * 60 * 24 * 30 * 1000;
const imgType = {
    ico: 'image/x-icon',
    svg: 'image/svg+xml',
    png: 'image/png',
};

function favicon(filePath) {
    let icon;
    return function faviconMiddleware(req, res, next) {
        const pathname = req.path || (req.originalUrl ? req.originalUrl.split('?')[0] : '');
        if (pathname !== '/favicon.ico') {
            next();
            return;
        }

        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.statusCode = req.method === 'OPTIONS' ? 200 : 405;
            res.setHeader('Allow', 'GET, HEAD, OPTIONS');
            res.setHeader('Content-Length', '0');
            res.end();
            return;
        }

        if (icon) {
            send(req, res, icon);
            return;
        }

        fs.readFile(filePath, (err, buf) => {
            if (err) return next(err);
            icon = createIcon(buf, maxAge, filePath.slice(-3));
            send(req, res, icon);
        });
    };
}

function send(req, res, icon) {
    const headers = icon.headers;
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        res.setHeader(key, headers[key]);
    }
    res.statusCode = 200;
    res.setHeader('Content-Length', icon.body.length);
    if (req.method === 'HEAD') {
        res.end();
        return;
    }
    res.end(icon.body);
}

function createIcon(buf, maxAgeMs, type = 'ico') {
    return {
        body: buf,
        headers: {
            'Cache-Control': 'public, max-age=' + Math.floor(maxAgeMs / 1000),
            'ETag': etag(buf),
            'Content-Type': imgType[type] || 'image/x-icon',
        },
    };
}

function etag(entity) {
    if (entity.length === 0) {
        return '"0-2jmj7l5rSw0yVb/vlWAYkK/YBwk"';
    }
    const hash = crypto
        .createHash('sha256')
        .update(entity, 'utf8')
        .digest('base64')
        .substring(0, 27);
    const len = typeof entity === 'string' ? Buffer.byteLength(entity, 'utf8') : entity.length;
    return '"' + len.toString(16) + '-' + hash + '"';
}

module.exports = favicon;
