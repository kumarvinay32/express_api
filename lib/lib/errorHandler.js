'use strict';

const { isAllowedOrigin } = require('./securityHandler');

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const FS_ERROR_CODES = new Set(['ENOENT', 'EACCES', 'EISDIR', 'ENOTDIR', 'EPERM']);

const sanitizeRedirectUrl = (url, allowedOrigins) => {
    if (typeof url !== 'string' || !url.trim() || CONTROL_CHARS_RE.test(url)) {
        return null;
    }
    const trimmed = url.trim();
    // Allow strictly single-slash relative paths (block protocol-relative "//evil.com")
    if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
        return trimmed;
    }
    try {
        const parsed = new URL(trimmed);
        return isAllowedOrigin(parsed.origin, allowedOrigins) ? trimmed : null;
    } catch {
        return null;
    }
};

const isDbError = (err) => Boolean(
    err && typeof err === 'object' && (
        err.isDatabaseError ||
        (typeof err.name === 'string' && err.name.includes('Sequelize')) ||
        err.sqlState ||
        typeof err.errno === 'number'
    )
);

const isSensitiveError = (err) => {
    if (!err || typeof err !== 'object') {
        return false;
    }
    if (err.name === 'ConfigError' || err.name === 'PathSecurityError' || err.name === 'LoaderError') {
        return true;
    }
    if (FS_ERROR_CODES.has(err.code)) {
        return true;
    }
    return isDbError(err);
};

module.exports = (err, req, res, next) => {
    if (res.headersSent) {
        if (typeof req.writeLog === 'function') {
            req.writeLog("HeaderSentErr", `Action: ${req.getEnv ? req.getEnv('uri') : ''}\r\n${err?.stack || err}`);
        }
        return next(err);
    }
    const isProduction = process.env.NODE_ENV === 'production';
    const { responseErrorCode = 500 } = req.config || { responseErrorCode: 500 };
    const code = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode <= 599
        ? err.statusCode
        : (responseErrorCode || 500);

    let message = err?.message || 'Internal server error';
    if (isProduction) {
        if (err?.name === 'ConfigError') {
            message = 'Internal configuration error';
        } else if (isDbError(err)) {
            message = req.config?.db_error_message || 'Internal server error';
        } else if (isSensitiveError(err) || code >= 500) {
            message = 'Internal server error';
        }
    }

    const resp = {
        error: true,
        code,
        message,
        data: {},
    };
    if (Object.hasOwnProperty.call(req, 'app_lang') && req.app_lang && req._lng_messages && Object.hasOwnProperty.call(req._lng_messages, resp.message)) {
        resp.message = req._lng_messages[resp.message];
    }
    res._err_obj = err;

    const safeRedirectUrl = (
        Object.hasOwnProperty.call(res, "forceRedirect") &&
        res.forceRedirect &&
        Object.hasOwnProperty.call(res, "redirectUrl")
    )
        ? sanitizeRedirectUrl(res.redirectUrl, req.config?.allowedOrigins || [])
        : null;

    if (safeRedirectUrl) {
        const sep = safeRedirectUrl.includes('?') ? '&' : '?';
        res.redirect(302, `${safeRedirectUrl}${sep}error_message=${encodeURIComponent(resp.message)}`);
    } else {
        res.json(resp);
    }
};
