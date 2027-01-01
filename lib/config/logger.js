'use strict';

const fs = require('fs');
const path = require('path');
const { resolveContainedPath } = require('../safePath');

const safeStringify = (value) => {
    const seen = new WeakSet();
    try {
        return JSON.stringify(value, (_key, val) => {
            if (typeof val === 'bigint') {
                return val.toString();
            }
            if (val && typeof val === 'object') {
                if (seen.has(val)) {
                    return '[Circular]';
                }
                seen.add(val);
            }
            return val;
        }, 2);
    } catch {
        return String(value);
    }
};

module.exports = (req) => {
    /**
     * Log message synchronously to a file strictly inside `src/logs/`.
     *
     * @param {string} fname file name (may include nested relative subdirs) without `.log`.
     * @param {any} message message to write.
     * @param {boolean} append append (default true) or overwrite.
     */
    req.writeLog = (fname, message, append = true) => {
        let log_file_name = 'debug.log';
        if (message === undefined) {
            message = fname;
        } else {
            if (typeof fname !== 'string' || fname.trim().length === 0) {
                throw new Error('Invalid log file name.');
            }
            log_file_name = `${fname}.log`;
        }
        if (message && typeof message === 'object') {
            message = safeStringify(message);
        } else {
            message = String(message).replace(/\r/g, '\\r').replace(/\n/g, '\\n');
        }
        const log_file_path = resolveContainedPath(req._logs_dir, log_file_name, 'log file name');
        fs.mkdirSync(path.dirname(log_file_path), { recursive: true });
        const line = `${new Date().toString()}: ${message}\n`;
        if (append) {
            fs.appendFileSync(log_file_path, line);
        } else {
            fs.writeFileSync(log_file_path, line);
        }
    };

    /**
     * Restrict Log message to Console if disableConsoleLog=true.
     */
    const console_log = console.log;
    console.log = (...messages) => {
        if (!req.config.disableConsoleLog) {
            console_log.apply(console, messages);
        }
    };

    /**
     * Restrict Log Info message to Console if disableConsoleInfo=true.
     */
    const console_info = console.info;
    console.info = (...messages) => {
        if (!req.config.disableConsoleInfo) {
            console_info.apply(console, messages);
        }
    };
};
