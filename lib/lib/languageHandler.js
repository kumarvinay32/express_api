"use strict";

const fs = require("fs");
const path = require("path");
const { resolveModuleFile, requireModule, isModuleFile } = require("../loader");
const { resolveContainedPath } = require("../safePath");

class ConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = this.constructor.name;
        Error.captureStackTrace(this, this.constructor);
    }
}

const LOCALE_TAG_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/;
const langDirCache = new Map();

const getAvailableLangs = (langDir) => {
    if (!langDir || !fs.existsSync(langDir)) {
        return new Set();
    }
    const stat = fs.statSync(langDir);
    const cached = langDirCache.get(langDir);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
        return cached.langs;
    }
    const langs = new Set();
    for (const file of fs.readdirSync(langDir)) {
        if (file.startsWith('.') || !isModuleFile(file)) {
            continue;
        }
        langs.add(path.basename(file, path.extname(file)).toLowerCase());
    }
    langDirCache.set(langDir, { mtimeMs: stat.mtimeMs, langs });
    return langs;
};

const parseLocaleCandidate = (rawValue) => {
    if (typeof rawValue !== "string") {
        return null;
    }
    // Extract first tag from Accept-Language style headers (e.g. "en-US,en;q=0.9")
    const first = rawValue.split(",")[0].split(";")[0].trim().toLowerCase();
    if (!first || !LOCALE_TAG_RE.test(first)) {
        return null;
    }
    return first;
};

const resolveLanguageFile = (langDir, candidate, fallbackLang) => {
    const available = getAvailableLangs(langDir);
    const tries = [];
    if (candidate) {
        tries.push(candidate);
        const primary = candidate.split("-")[0];
        if (primary && primary !== candidate) {
            tries.push(primary);
        }
    }
    if (fallbackLang) {
        const fb = String(fallbackLang).trim().toLowerCase();
        if (LOCALE_TAG_RE.test(fb)) {
            tries.push(fb);
        }
    }

    for (const lang of tries) {
        if (!available.has(lang)) {
            continue;
        }
        const safeBase = resolveContainedPath(langDir, lang, "language");
        const resolved = resolveModuleFile(safeBase);
        if (resolved) {
            const safeResolved = resolveContainedPath(langDir, path.basename(resolved), "language");
            return { lang, file: safeResolved };
        }
    }
    return null;
};

const _format = (message, ...values) => {
    if (values == null || !Array.isArray(values) || values.length <= 0) {
        return message;
    }
    let chunkIndex = 0;
    const placeholdersRegex = /\?/g;
    let result = '';
    let valuesIndex = 0;
    let match;
    while (valuesIndex < values.length && (match = placeholdersRegex.exec(message))) {
        result += message.slice(chunkIndex, match.index) + (values[valuesIndex] ?? '');
        chunkIndex = placeholdersRegex.lastIndex;
        valuesIndex++;
    }
    if (chunkIndex === 0) {
        return message;
    }
    if (chunkIndex < message.length) {
        return result + message.slice(chunkIndex);
    }
    return result;
};

module.exports = (req) => {
    if (Object.hasOwnProperty.call(req, "config") && Object.hasOwnProperty.call(req.config, "lang") && req.config.lang) {
        if (!Object.hasOwnProperty.call(req.config, "lang_var") || !req.config.lang_var) {
            throw new ConfigError("Application language identifier not defined, Please define 'lang_var' in appConfig.js.");
        }
        const rawLang = typeof req.config.lang_var === 'function'
            ? req.config.lang_var(req)
            : req.getEnv(req.config.lang_var);
        const candidate = parseLocaleCandidate(rawLang);
        const defaultLang = req.config.lang_default || 'en';
        const match = resolveLanguageFile(req._lang_dir, candidate, defaultLang);
        if (!match) {
            if (process.env.NODE_ENV === 'production') {
                throw new ConfigError(`Configured language file is unavailable.`);
            }
            throw new ConfigError(`Language "${candidate || defaultLang}" file not found in "${req._lang_dir}".`);
        }
        req.app_lang = match.lang;
        req._lng_messages = requireModule(match.file);
        req.formatMessage = function (...args) {
            let message = args[0] || ``;
            if (req._lng_messages && Object.hasOwnProperty.call(req._lng_messages, message)) {
                args[0] = req._lng_messages[message];
            }
            return _format(...args);
        };
    }
};
