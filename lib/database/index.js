'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Sequelize = require('sequelize');
const ProxyConnectionManager = require('./driver');
const { parseCompoundToken } = require('./proxyCrypto');
const mysql = require('./mysql');
const { resolveModuleFile, requireModule, isModuleFile } = require('../loader');
const { resolveContainedPath } = require('../safePath');

const DEFAULT_ADHOC_IDLE_TTL_MS = 10 * 60 * 1000;
const SAFE_CLOSE_RETRY_MS = 30 * 1000;
const SAFE_CLOSE_DRAIN_POLL_MS = 1000;
const DEFAULT_DRAIN_TIMEOUT_MS = 60 * 1000;
const fnIds = new WeakMap();
let nextFnId = 1;

const getFnId = (fn) => {
    if (!fnIds.has(fn)) {
        fnIds.set(fn, `fn:${nextFnId++}`);
    }
    return fnIds.get(fn);
};

const stableSerialize = (value) => {
    if (value === undefined) return undefined;
    if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
        return value;
    }
    if (typeof value === 'bigint') {
        return `bigint:${value.toString()}`;
    }
    if (typeof value === 'function') {
        return getFnId(value);
    }
    if (Buffer.isBuffer(value)) {
        return `buf:${value.toString('base64')}`;
    }
    if (Array.isArray(value)) {
        return value.map(stableSerialize);
    }
    if (typeof value === 'object') {
        const sorted = {};
        for (const key of Object.keys(value).sort()) {
            const v = stableSerialize(value[key]);
            if (v !== undefined) {
                sorted[key] = v;
            }
        }
        return sorted;
    }
    return String(value);
};

const systemTimeZone = () => {
    let tzo = Number((new Date()).getTimezoneOffset());
    let tzs = '-';
    if (tzo <= 0) {
        tzs = '+';
        tzo *= -1;
    }
    return tzs + `${Math.floor(tzo / 60)}`.padStart(2, '0') + ':' + `${tzo % 60}`.padStart(2, '0');
};

const isLoopbackHost = (hostname) => {
    const h = (hostname || '').toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
};

class ConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = this.constructor.name;
        Error.captureStackTrace(this, this.constructor);
    }
}

const buildConnection = (identifier, rawDbConf, options = {}) => {
    if (!rawDbConf || typeof rawDbConf !== 'object' || Array.isArray(rawDbConf)) {
        throw new ConfigError(`Invalid Database Configuration for: ${identifier}`);
    }
    // Never mutate the caller's config object
    const dbConf = { ...rawDbConf };
    const hasTokenProp = Object.hasOwnProperty.call(dbConf, 'token') && dbConf.token !== undefined && dbConf.token !== null;
    const hasDirectCreds =
        Object.hasOwnProperty.call(dbConf, 'username') &&
        Object.hasOwnProperty.call(dbConf, 'password') &&
        Object.hasOwnProperty.call(dbConf, 'database');

    if (!(hasTokenProp || hasDirectCreds)) {
        throw new ConfigError(`Invalid Database Configuration for: ${identifier}, Provide either token, or username, password, and database.`);
    }
    if (!Object.hasOwnProperty.call(dbConf, 'host') || typeof dbConf.host !== 'string' || !dbConf.host.trim()) {
        throw new ConfigError(`Invalid Database Configuration for: ${identifier}, host is missing.`);
    }

    if (hasTokenProp) {
        const isTokenFn = typeof dbConf.token === 'function';
        if (!isTokenFn && !parseCompoundToken(dbConf.token)) {
            throw new ConfigError(`Invalid Database Configuration for: ${identifier}, token must be a non-empty "<tokenId>.<secret>" string or function.`);
        }
        let parsedUrl;
        try {
            parsedUrl = new URL(dbConf.host.trim());
        } catch {
            throw new ConfigError(`Invalid Database Configuration for: ${identifier}, proxy host must be a valid http(s) URL.`);
        }
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            throw new ConfigError(`Invalid Database Configuration for: ${identifier}, proxy host must use http:// or https://.`);
        }
        if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
            throw new ConfigError(`Invalid Database Configuration for: ${identifier}, proxy host must not contain credentials, query parameters, or fragments.`);
        }
        if (process.env.NODE_ENV === 'production' && parsedUrl.protocol === 'http:' && !isLoopbackHost(parsedUrl.hostname)) {
            process.emitWarning(
                `Proxy connection "${identifier}" uses unencrypted http:// in production (${parsedUrl.hostname}). Use https://.`,
                'SecurityWarning'
            );
        }
    }

    const connectTimeout = isNaN(dbConf.connectTimeout) ? 10 * 1000 : Number(dbConf.connectTimeout);
    const queryTimeout = isNaN(dbConf.queryTimeout) ? undefined : Number(dbConf.queryTimeout);
    const keepAlive = dbConf.keepAlive !== false;

    dbConf.dialect = 'mysql';
    dbConf.dialectOptions = {
        connectTimeout,
        multipleStatements: Object.hasOwnProperty.call(dbConf, 'multipleStatements') ? Boolean(dbConf.multipleStatements) : false,
        dateStrings: Object.hasOwnProperty.call(dbConf, 'dateStrings') ? Boolean(dbConf.dateStrings) : true,
    };
    delete dbConf.dateStrings;
    delete dbConf.multipleStatements;
    delete dbConf.queryTimeout;
    delete dbConf.keepAlive;

    if (!Object.hasOwnProperty.call(dbConf, 'timezone')) {
        dbConf.timezone = systemTimeZone();
    }
    if (Object.hasOwnProperty.call(dbConf, 'logging') && typeof dbConf.logging === 'function') {
        const logger = dbConf.logging;
        dbConf.logging = (sql, ...rest) => {
            logger(sql, ...rest);
        };
        dbConf.logQueryParameters = Boolean(dbConf.logQueryParameters);
        dbConf.benchmark = true;
    } else {
        dbConf.logging = false;
    }
    if (!Object.hasOwnProperty.call(dbConf, 'pool')) {
        dbConf.pool = options.isAdhoc
            ? { min: 0, max: 10, idle: 30000, acquire: 30000, evict: 1000 }
            : { min: 2, max: 20, idle: 30000, acquire: 30000, evict: 1000 };
    }

    const { database = 'db', username = 'user', password = 'pwd', token, host, connectTimeout: _ct, ...extraConfig } = dbConf;
    if (hasTokenProp) {
        const sequelize = new Sequelize(database, username, password, extraConfig);
        const tokenProvider = typeof token === 'function' ? token : () => token;
        sequelize.connectionManager = new ProxyConnectionManager(
            sequelize.dialect,
            sequelize,
            tokenProvider,
            host.trim(),
            { connectTimeout, queryTimeout, keepAlive }
        );
        return sequelize;
    }
    return new Sequelize(database, username, password, { ...extraConfig, host });
};

const adhocConnectionKey = (credentials) => {
    return crypto.createHash('sha256').update(JSON.stringify(stableSerialize({
        host: credentials.host,
        port: credentials.port,
        database: credentials.database,
        username: credentials.username,
        password: credentials.password,
        token: credentials.token ?? undefined,
        ssl: credentials.ssl,
        multipleStatements: credentials.multipleStatements,
        timezone: credentials.timezone,
        dateStrings: credentials.dateStrings,
        keepAlive: credentials.keepAlive,
        queryTimeout: credentials.queryTimeout,
        connectTimeout: credentials.connectTimeout,
        pool: credentials.pool,
        logging: credentials.logging,
        logQueryParameters: credentials.logQueryParameters,
    }))).digest('hex');
};

const loadModelsInto = (req, target, connectionLabel, folderName, connection) => {
    target[`${connectionLabel}_connection`] = connection;
    const modelsDir = resolveContainedPath(req._models_dir, folderName, 'models folder');
    if (fs.existsSync(modelsDir)) {
        const initModelsFile = resolveModuleFile(path.join(modelsDir, 'init-models'));
        if (initModelsFile) {
            const safeInit = resolveContainedPath(req._models_dir, path.relative(req._models_dir, initModelsFile), 'models file');
            const models = requireModule(safeInit)(connection);
            Object.assign(target, models);
        } else {
            const files = fs.readdirSync(modelsDir);
            files.forEach((file) => {
                const base = file.replace(/\.[^.]+$/, '');
                if (file.indexOf('.') !== 0 && isModuleFile(file) && base !== 'index' && base !== 'init-models') {
                    const safeFile = resolveContainedPath(req._models_dir, path.relative(req._models_dir, path.join(modelsDir, file)), 'model file');
                    const model = requireModule(safeFile)(connection, Sequelize.DataTypes);
                    target[model.name] = model;
                }
            });
            Object.keys(target).forEach((modelName) => {
                if (target[modelName] && Object.hasOwnProperty.call(target[modelName], 'associate') && target[modelName].associate) {
                    target[modelName].associate(target);
                }
            });
        }
    }
};

module.exports = (req) => {
    if (!Object.hasOwnProperty.call(req, 'config') || !Object.hasOwnProperty.call(req.config, 'databases')) {
        throw new ConfigError('DataBase Configuration not found.');
    }
    if (!req.config.databases || typeof req.config.databases !== 'object') {
        throw new ConfigError('Invalid DataBase Configuration.');
    }

    const adhocIdleTtlMs = (typeof req.config.adhocIdleTtlMs === 'number' && Number.isFinite(req.config.adhocIdleTtlMs) && req.config.adhocIdleTtlMs >= 0)
        ? req.config.adhocIdleTtlMs
        : DEFAULT_ADHOC_IDLE_TTL_MS;

    req._conn = new Map();
    Sequelize.DATE.types.mysql = ['DATE'];
    for (const db_name of Object.keys(req.config.databases)) {
        req._conn.set(db_name, buildConnection(db_name, req.config.databases[db_name]));
    }

    req._adhocConn = new Map();
    req._adhocMeta = new Map();
    req._ormCache = new Map();
    const connMetaMap = new WeakMap();

    const evictOrmForAdhocKey = (key) => {
        const prefix = `adhoc:${key}:`;
        for (const cacheKey of Array.from(req._ormCache.keys())) {
            if (cacheKey.startsWith(prefix)) {
                req._ormCache.delete(cacheKey);
            }
        }
    };

    const clearAdhocTimer = (meta) => {
        if (meta && meta.timer) {
            clearTimeout(meta.timer);
            meta.timer = null;
        }
    };

    const clearDrainTimer = (meta) => {
        if (meta && meta.drainTimer) {
            clearTimeout(meta.drainTimer);
            meta.drainTimer = null;
        }
    };

    const isConnectionClosed = (connection, meta) => {
        if (!connection) return true;
        if (meta && (meta.closed || meta.closing)) return true;
        const cm = connection.connectionManager;
        if (cm && (cm._closed === true || cm.pool === null)) return true;
        return false;
    };

    const hasActiveUsage = (connection, meta) => {
        if (meta && meta.activeOps > 0) return true;
        const pool = connection && connection.connectionManager ? connection.connectionManager.pool : null;
        if (!pool) return false;
        return Boolean(
            (typeof pool.borrowed === 'number' && pool.borrowed > 0) ||
            (typeof pool.pending === 'number' && pool.pending > 0) ||
            (typeof pool.waiting === 'number' && pool.waiting > 0)
        );
    };

    const touchMeta = (key, meta) => {
        meta.lastUsedAt = Date.now();
        if (!meta.closing && !meta.closed && req._adhocMeta.get(key) === meta) {
            scheduleIdleEviction(key, meta);
        }
    };

    const wrapAsyncOp = (obj, methodName, key, meta) => {
        if (!obj || typeof obj[methodName] !== 'function') return;
        const orig = obj[methodName].bind(obj);
        obj[methodName] = function (...args) {
            meta.activeOps += 1;
            touchMeta(key, meta);
            let settled = false;
            const done = () => {
                if (!settled) {
                    settled = true;
                    meta.activeOps = Math.max(0, meta.activeOps - 1);
                    if (!meta.closing && !meta.closed && req._adhocMeta.get(key) === meta) {
                        meta.lastUsedAt = Date.now();
                    }
                }
            };
            try {
                const res = orig(...args);
                if (res && typeof res.then === 'function') {
                    return res.then(
                        (val) => { done(); return val; },
                        (err) => { done(); throw err; }
                    );
                }
                done();
                return res;
            } catch (err) {
                done();
                throw err;
            }
        };
    };

    const instrumentAdhocConnection = (key, meta) => {
        const conn = meta.connection;
        connMetaMap.set(conn, meta);
        meta.rawClose = typeof conn.close === 'function' ? conn.close.bind(conn) : async () => {};

        if (typeof conn.close === 'function') {
            conn.close = async () => {
                clearAdhocTimer(meta);
                clearDrainTimer(meta);
                meta.closing = true;
                if (req._adhocConn.get(key) === conn) req._adhocConn.delete(key);
                if (req._adhocMeta.get(key) === meta) req._adhocMeta.delete(key);
                evictOrmForAdhocKey(key);
                if (meta.closed) return;
                meta.closed = true;
                return await meta.rawClose();
            };
        }

        wrapAsyncOp(conn, 'query', key, meta);
        wrapAsyncOp(conn, 'transaction', key, meta);
        if (conn.connectionManager) {
            wrapAsyncOp(conn.connectionManager, 'getConnection', key, meta);
            const pool = conn.connectionManager.pool;
            if (pool && typeof pool.queryStream === 'function') {
                const origStream = pool.queryStream.bind(pool);
                pool.queryStream = function (...args) {
                    meta.activeOps += 1;
                    touchMeta(key, meta);
                    let released = false;
                    const done = () => {
                        if (!released) {
                            released = true;
                            meta.activeOps = Math.max(0, meta.activeOps - 1);
                            if (!meta.closing && !meta.closed && req._adhocMeta.get(key) === meta) {
                                meta.lastUsedAt = Date.now();
                            }
                        }
                    };
                    try {
                        const stream = origStream(...args);
                        if (stream && typeof stream.once === 'function') {
                            stream.once('end', done);
                            stream.once('close', done);
                            stream.once('error', done);
                        } else {
                            done();
                        }
                        return stream;
                    } catch (err) {
                        done();
                        throw err;
                    }
                };
            }
        }
    };

    const scheduleDrainClose = (key, meta, drainTimeoutMs = DEFAULT_DRAIN_TIMEOUT_MS) => {
        const startedAt = Date.now();
        const poll = () => {
            meta.drainTimer = null;
            if (meta.closed) return;
            if (!hasActiveUsage(meta.connection, meta) || Date.now() - startedAt >= drainTimeoutMs) {
                meta.closed = true;
                Promise.resolve(meta.rawClose()).catch(() => {});
                return;
            }
            meta.drainTimer = setTimeout(poll, SAFE_CLOSE_DRAIN_POLL_MS);
            meta.drainTimer.unref?.();
        };
        clearDrainTimer(meta);
        meta.drainTimer = setTimeout(poll, SAFE_CLOSE_DRAIN_POLL_MS);
        meta.drainTimer.unref?.();
    };

    const scheduleIdleEviction = (key, meta, delayMs = adhocIdleTtlMs) => {
        if (adhocIdleTtlMs <= 0 || meta.closing || meta.closed) {
            return;
        }
        clearAdhocTimer(meta);
        meta.timer = setTimeout(() => {
            meta.timer = null;
            if (meta.closing || meta.closed || req._adhocMeta.get(key) !== meta) {
                return;
            }
            const elapsed = Date.now() - meta.lastUsedAt;
            if (elapsed < adhocIdleTtlMs) {
                scheduleIdleEviction(key, meta, adhocIdleTtlMs - elapsed);
                return;
            }
            // Safe close: defer closing if the pool still has active queries, borrowed, or pending connections
            if (hasActiveUsage(meta.connection, meta)) {
                scheduleIdleEviction(key, meta, SAFE_CLOSE_RETRY_MS);
                return;
            }
            meta.closing = true;
            meta.closed = true;
            req._adhocConn.delete(key);
            req._adhocMeta.delete(key);
            evictOrmForAdhocKey(key);
            Promise.resolve(meta.rawClose()).catch(() => {});
        }, delayMs);
        meta.timer.unref?.();
    };

    const getOrBuildAdhocConnection = (credentials) => {
        const key = adhocConnectionKey(credentials);
        if (req._adhocConn.has(key)) {
            const existing = req._adhocConn.get(key);
            const meta = req._adhocMeta.get(key);
            if (!isConnectionClosed(existing, meta)) {
                touchMeta(key, meta);
                return { key, connection: existing };
            }
            clearAdhocTimer(meta);
            req._adhocConn.delete(key);
            req._adhocMeta.delete(key);
            evictOrmForAdhocKey(key);
        }
        const { models: _models, ...connectionCreds } = credentials;
        const conn = buildConnection('adhoc', connectionCreds, { isAdhoc: true });
        const meta = {
            connection: conn,
            lastUsedAt: Date.now(),
            timer: null,
            drainTimer: null,
            activeOps: 0,
            closing: false,
            closed: false,
            rawClose: async () => {},
        };
        instrumentAdhocConnection(key, meta);
        req._adhocConn.set(key, conn);
        req._adhocMeta.set(key, meta);
        scheduleIdleEviction(key, meta);
        return { key, connection: conn };
    };

    const resolveConnection = (target) => {
        if (target && typeof target === 'object') {
            return getOrBuildAdhocConnection(target).connection;
        }
        const dbName = (target === undefined || target === null || target === '') ? 'default' : String(target);
        if (!req._conn.has(dbName)) {
            throw new ConfigError(`Database configuration "${dbName}" not found.`);
        }
        return req._conn.get(dbName);
    };

    req.getConnection = (target) => {
        if (target && typeof target === 'object') {
            const conn = getOrBuildAdhocConnection(target).connection;
            return new mysql(conn, null, {
                reacquire: () => getOrBuildAdhocConnection(target).connection,
                isClosed: (c) => isConnectionClosed(c, connMetaMap.get(c)),
            });
        }
        return new mysql(resolveConnection(target));
    };

    req.getConnectionORM = (target) => {
        let connection, folderName, cacheKey;
        if (target && typeof target === 'object') {
            if (!target.models) {
                throw new ConfigError('getConnectionORM requires a "models" field naming the model folder to load.');
            }
            const built = getOrBuildAdhocConnection(target);
            connection = built.connection;
            folderName = target.models;
            cacheKey = `adhoc:${built.key}:${folderName}`;
        } else {
            const db_name = (target === undefined || target === null || target === '') ? 'default' : String(target);
            if (!req._conn.has(db_name)) {
                throw new ConfigError(`Database configuration "${db_name}" not found.`);
            }
            connection = req._conn.get(db_name);
            folderName = db_name;
            cacheKey = `dbname:${db_name}`;
        }
        if (!req._ormCache.has(cacheKey)) {
            const orm = { sequelize: Sequelize, Op: Sequelize.Op, QueryTypes: Sequelize.QueryTypes, connection };
            loadModelsInto(req, orm, folderName, folderName, connection);
            req._ormCache.set(cacheKey, orm);
        }
        return req._ormCache.get(cacheKey);
    };

    req.closeConnection = async (target, closeOptions = {}) => {
        if (target && typeof target === 'object') {
            const key = adhocConnectionKey(target);
            const meta = req._adhocMeta.get(key);
            clearAdhocTimer(meta);
            req._adhocMeta.delete(key);
            evictOrmForAdhocKey(key);
            const conn = req._adhocConn.get(key);
            req._adhocConn.delete(key);
            if (!meta) {
                if (conn && typeof conn.close === 'function') {
                    await conn.close();
                }
                return;
            }
            meta.closing = true;
            if (meta.closed) {
                return;
            }
            const force = Boolean(closeOptions && closeOptions.force === true);
            if (force || !hasActiveUsage(meta.connection, meta)) {
                clearDrainTimer(meta);
                meta.closed = true;
                await meta.rawClose();
                return;
            }
            const drainTimeoutMs = (closeOptions && typeof closeOptions.drainTimeoutMs === 'number' && closeOptions.drainTimeoutMs >= 0)
                ? closeOptions.drainTimeoutMs
                : DEFAULT_DRAIN_TIMEOUT_MS;
            scheduleDrainClose(key, meta, drainTimeoutMs);
        }
    };
};

module.exports.buildConnection = buildConnection;
module.exports.ConfigError = ConfigError;
