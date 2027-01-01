'use strict';

const fs = require('fs');
const path = require('path');

class PathSecurityError extends Error {
    constructor(message) {
        super(message);
        this.name = 'PathSecurityError';
        Error.captureStackTrace(this, this.constructor);
    }
}

const isInsideBase = (baseDir, targetPath) => {
    const rel = path.relative(baseDir, targetPath);
    if (rel === '') {
        return true;
    }
    return !rel.startsWith('..') && !path.isAbsolute(rel);
};

/**
 * Resolve a user/app-supplied relative path and verify it stays strictly
 * inside `baseDir` (including symlink realpath verification when existing).
 *
 * @param {string} baseDir trusted root directory.
 * @param {string} untrustedRel relative path segment(s).
 * @param {string} label human-readable label for errors.
 * @returns {string} resolved absolute path guaranteed to stay within baseDir.
 */
const resolveContainedPath = (baseDir, untrustedRel, label = 'path') => {
    if (typeof untrustedRel !== 'string' || untrustedRel.trim().length === 0) {
        throw new PathSecurityError(`Invalid ${label}.`);
    }
    if (untrustedRel.includes('\0')) {
        throw new PathSecurityError(`Invalid ${label}.`);
    }
    const normalizedInput = untrustedRel.replace(/\\/g, '/');
    if (path.isAbsolute(untrustedRel) || normalizedInput.startsWith('/') || /^[a-zA-Z]:/.test(normalizedInput)) {
        throw new PathSecurityError(`Invalid ${label}: absolute paths are not allowed.`);
    }

    const resolvedBase = path.resolve(baseDir);
    const baseReal = fs.existsSync(resolvedBase) ? fs.realpathSync(resolvedBase) : resolvedBase;
    const candidate = path.resolve(baseReal, untrustedRel);

    if (!isInsideBase(baseReal, candidate) || candidate === baseReal) {
        throw new PathSecurityError(`Invalid ${label}: path escapes allowed directory.`);
    }

    if (fs.existsSync(candidate)) {
        const candidateReal = fs.realpathSync(candidate);
        if (!isInsideBase(baseReal, candidateReal)) {
            throw new PathSecurityError(`Invalid ${label}: symlink escapes allowed directory.`);
        }
        return candidateReal;
    }

    // Walk up to closest existing ancestor to catch symlinked parent dirs
    let probe = path.dirname(candidate);
    while (probe !== baseReal && probe !== path.dirname(probe)) {
        if (fs.existsSync(probe)) {
            const probeReal = fs.realpathSync(probe);
            if (!isInsideBase(baseReal, probeReal)) {
                throw new PathSecurityError(`Invalid ${label}: parent symlink escapes allowed directory.`);
            }
            break;
        }
        probe = path.dirname(probe);
    }

    return candidate;
};

/**
 * Determine the consumer project root directory. Supports explicit APP_ROOT
 * override, falls back to walking up from __dirname looking for package.json
 * / src outside node_modules, and finally process.cwd().
 */
const resolveRootDir = (fromDir) => {
    if (process.env.APP_ROOT && process.env.APP_ROOT.trim()) {
        return path.resolve(process.env.APP_ROOT.trim());
    }
    const legacyRoot = path.dirname(path.dirname(path.dirname(path.dirname(path.dirname(path.resolve(fromDir))))));
    if (
        !legacyRoot.endsWith(`${path.sep}node_modules`) &&
        (fs.existsSync(path.join(legacyRoot, 'package.json')) || fs.existsSync(path.join(legacyRoot, process.env.SRC || 'src')))
    ) {
        return legacyRoot;
    }
    return process.cwd();
};

/**
 * Validate the configured SRC directory name (allows "/" root mode as documented).
 */
const validateSrcDir = (srcValue) => {
    if (srcValue === undefined || srcValue === null || String(srcValue).trim() === '') {
        return 'src';
    }
    const raw = String(srcValue).trim();
    if (raw.includes('\0')) {
        throw new PathSecurityError('Invalid SRC directory: null bytes are not allowed.');
    }
    if (raw === '/' || raw === '\\') {
        return raw;
    }
    const normalized = raw.replace(/\\/g, '/');
    if (path.isAbsolute(raw) || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
        throw new PathSecurityError('Invalid SRC directory: absolute paths are not allowed.');
    }
    const base = path.resolve(process.cwd());
    const target = path.resolve(base, raw);
    if (!isInsideBase(base, target)) {
        throw new PathSecurityError('Invalid SRC directory: path escapes project root.');
    }
    return raw;
};

module.exports = {
    PathSecurityError,
    isInsideBase,
    resolveContainedPath,
    resolveRootDir,
    validateSrcDir,
};
