'use strict';

const config = require("../config");
const path = require("path");
const getEnv = require("../lib/getEnv");
const { resolveModuleFile, requireModule, SUPPORTED_EXTENSIONS } = require("../loader");
const { resolveContainedPath } = require("../safePath");

process.on("message", async ({ activity = 'index', execFunction = 'main', payload = {}, headers = {} }) => {
    const normalizedHeaders = {};
    if (headers && typeof headers === 'object') {
        for (const [k, v] of Object.entries(headers)) {
            normalizedHeaders[k.toLowerCase()] = v;
        }
    }
    const safeConfig = config.config && typeof config.config === 'object' ? { ...config.config } : {};
    delete safeConfig.databases;
    const req = {
        method: 'THREAD',
        secure: true,
        originalUrl: `/${activity}/${execFunction}`,
        protocol: 'file',
        headers: normalizedHeaders,
        connection: {},
        ...config,
        config: safeConfig,
        begin_timestamp: new Date(),
    };
    if (!Object.hasOwnProperty.call(req, 'get') || typeof req.get !== 'function') {
        req.get = (k) => (typeof k === 'string' ? (req.headers[k.toLowerCase()] || '') : '');
    }
    getEnv(req);
    const send = process.send;
    process.send = function (body) {
        try {
            req.end_timestamp = new Date();
            req.thread_response_logger(req, req._err_obj, body);
            return send.call(this, body);
        } catch (err) {
            const resp = { error: true, message: err.message };
            req._err_obj = err;
            return send.call(this, resp);
        }
    };
    try {
        const safeBase = resolveContainedPath(req._activity_dir, activity, 'activity');
        const activity_path = resolveModuleFile(safeBase);
        if (!activity_path) {
            throw new Error(`Activity "${activity}" not found.`);
        }
        const safeResolved = resolveContainedPath(req._activity_dir, path.relative(req._activity_dir, activity_path), 'activity');
        const activities = requireModule(safeResolved);
        if (
            !activities ||
            typeof execFunction !== 'string' ||
            !Object.hasOwn(activities, execFunction) ||
            typeof activities[execFunction] !== 'function'
        ) {
            throw new Error(`Activity Function (${execFunction}) not defined.`);
        }
        const output = await activities[execFunction](req, payload);
        process.send(output);
    } catch (err) {
        const resp = {
            error: true,
            message: err && err.name === 'PathSecurityError' ? 'Invalid activity path.' : (err?.message || 'Something went wrong!'),
        };
        if (err && err.name === 'PathSecurityError') {
            resp.code = 'INVALID_ACTIVITY_PATH';
            resp.statusCode = 400;
        } else if (Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode <= 599) {
            resp.statusCode = err.statusCode;
        }
        if (Object.hasOwnProperty.call(req.config, 'db_error_message') && req.config.db_error_message) {
            if (err && (err.isDatabaseError || (typeof err.name === 'string' && err.name.includes("Sequelize")) || err.sqlState || typeof err.errno === 'number')) {
                resp.message = req.config.db_error_message;
            }
        }
        req._err_obj = err;
        process.send(resp);
    }
});
