'use strict';

const { randomUUID: generateRequestId } = require('crypto');

const TRACE_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

const MULTI_PART_PUBLIC_SUFFIXES = new Set([
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
    'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
    'co.in', 'net.in', 'org.in', 'ac.in', 'gov.in',
    'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
    'co.nz', 'net.nz', 'org.nz',
    'com.br', 'net.br', 'org.br',
    'co.za', 'org.za',
    'com.sg', 'com.mx', 'com.cn', 'com.hk', 'com.tw', 'co.kr',
    'co.id', 'com.tr', 'com.ar', 'co.il',
    'github.io', 'vercel.app', 'netlify.app', 'herokuapp.com', 'appspot.com', 'pages.dev', 'fly.dev',
]);

const sanitizeTraceId = (value) => {
    if (typeof value !== 'string') {
        return generateRequestId();
    }
    const trimmed = value.trim();
    return TRACE_ID_RE.test(trimmed) ? trimmed : generateRequestId();
};

const isAllowedOrigin = (origin, allowedOrigins = []) => {
    if (!origin || typeof origin !== 'string') return false;

    try {
        const originUrl = new URL(origin);
        if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
            return false;
        }
        const originHost = originUrl.host.toLowerCase();
        const originHostname = originUrl.hostname.toLowerCase();
        const originPort = originUrl.port;

        return allowedOrigins.some((rawEntry) => {
            if (typeof rawEntry !== 'string') return false;
            const entry = rawEntry.trim();
            if (!entry || entry === '*') return false;

            // Exact match
            if (!entry.includes('*')) {
                return origin === entry;
            }

            // Wildcard subdomain match — enforce exact scheme and optional port match
            const wildcardMatch = entry.match(/^(https?:)\/\/\*\.([^/:]+)(?::(\d+))?$/i);
            if (!wildcardMatch) return false;

            const allowedScheme = wildcardMatch[1].toLowerCase();
            const allowedBaseDomain = wildcardMatch[2].toLowerCase();
            const allowedPort = wildcardMatch[3] || '';

            if (originUrl.protocol !== allowedScheme) return false;
            if (originPort !== allowedPort) return false;

            // Block *.com, *.co.uk, etc.
            const labels = allowedBaseDomain.split('.');
            if (labels.length < 2 || MULTI_PART_PUBLIC_SUFFIXES.has(allowedBaseDomain)) {
                return false;
            }

            const hostMatches =
                originHostname === allowedBaseDomain ||
                originHostname.endsWith(`.${allowedBaseDomain}`);

            return hostMatches && originHost === (allowedPort ? `${originHostname}:${allowedPort}` : originHostname);
        });
    } catch {
        return false;
    }
};

// Middleware for CORS and Security Headers
const bindResponseHeaders = (req, res, next) => {
    const isProduction = process.env.NODE_ENV === 'production';

    // ---------- Hardening ----------
    res.removeHeader('X-Powered-By');
    res.removeHeader('Server');

    // ---------- CORS ----------
    const origin = req.headers.origin;
    const allowedOrigins = Array.isArray(req.config?.allowedOrigins) ? req.config.allowedOrigins : [];

    if (!isProduction && allowedOrigins.includes('*')) {
        // Dev/Test only: allow all origins, no credentials
        res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (isAllowedOrigin(origin, allowedOrigins)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
    }

    // ---------- Security Headers ----------
    if (req.secure || req.config?.forceHsts === true) {
        res.setHeader(
            'Strict-Transport-Security',
            'max-age=31536000; includeSubDomains; preload'
        );
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
        'Permissions-Policy',
        'geolocation=(), microphone=(), camera=(), payment=()'
    );
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Cache-Control', 'no-store');

    // ---- Custom headers ----
    if (req.config?.headers && typeof req.config.headers === 'object') {
        Object.entries(req.config.headers).forEach(([key, value]) => {
            if (value && typeof value === 'string' && typeof key === 'string' && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key)) {
                res.setHeader(key, value);
            }
        });
    }

    // ---------- Traceability ----------
    res.setHeader('X-Request-ID', sanitizeTraceId(req.headers['x-request-id']));
    res.setHeader('X-Correlation-ID', sanitizeTraceId(req.headers['x-correlation-id']));

    // ---------- Preflight ----------
    if (req.method === 'OPTIONS') {
        let methods = req.config?.allowedMethods || 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
        if (Array.isArray(methods)) {
            methods = methods.join(', ');
        }
        res.setHeader('Access-Control-Allow-Methods', methods);

        let allowHeaders = req.config?.allowedHeaders || '';
        if (Array.isArray(allowHeaders)) {
            allowHeaders = allowHeaders.join(',');
        }
        res.setHeader(
            'Access-Control-Allow-Headers',
            ['Content-Type', 'Authorization', 'X-Request-ID', 'X-Correlation-ID', ...String(allowHeaders).split(',')]
                .map((h) => h.trim()).filter(Boolean).join(', ')
        );

        res.setHeader('Access-Control-Max-Age', '86400');

        res.statusCode = 204;
        res.setHeader('Content-Length', '0');
        return res.end();
    }

    next();
};

bindResponseHeaders.isAllowedOrigin = isAllowedOrigin;
bindResponseHeaders.sanitizeTraceId = sanitizeTraceId;
module.exports = bindResponseHeaders;
