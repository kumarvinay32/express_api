'use strict';

const http = require('http');
const https = require('https');
const EventEmitter = require('events');
const { Readable } = require('stream');
const { StringDecoder } = require('string_decoder');
const {
    ENC_REQ_CONTENT_TYPE,
    ENC_RES_CONTENT_TYPE,
    sealProxyRequest,
    createFrameDecryptor,
} = require('./proxyCrypto');

const CLIENT_VERSION_HEADER = 'express_api/3.0.0';
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_PLAIN_ERROR_BYTES = 64 * 1024;
const DEFAULT_MAX_LINE_BYTES = 32 * 1024 * 1024;
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

const resolveMaxLineBytes = (options) => (
    options && Number.isInteger(options.maxLineBytes) && options.maxLineBytes > 0
        ? options.maxLineBytes
        : DEFAULT_MAX_LINE_BYTES
);

const sharedHttpAgent = new http.Agent({ keepAlive: true });
const sharedHttpsAgent = new https.Agent({ keepAlive: true });

const SET_ISOLATION_RE = /^\s*SET\s+TRANSACTION\s+ISOLATION\s+LEVEL\s+(READ\s+UNCOMMITTED|READ\s+COMMITTED|REPEATABLE\s+READ|SERIALIZABLE)\s*;?\s*$/i;
const START_TX_RE = /^\s*(START\s+TRANSACTION|BEGIN)\s*;?\s*$/i;
const UNSUPPORTED_START_TX_RE = /^\s*START\s+TRANSACTION\s+.+;?\s*$/i;
const COMMIT_TX_RE = /^\s*COMMIT\s*;?\s*$/i;
const ROLLBACK_TX_RE = /^\s*ROLLBACK\s*;?\s*$/i;

const buildProxyError = (payload, statusCode) => {
    const msg = (payload && typeof payload.error === 'string' && payload.error)
        ? payload.error
        : `Proxy request failed (HTTP ${statusCode})`;
    const err = new Error(msg);
    err.statusCode = statusCode;
    if (payload && payload.code) {
        err.code = payload.code;
    }
    if (payload && payload.errno !== undefined) {
        err.errno = payload.errno;
    }
    if (payload && payload.sqlState !== undefined) {
        err.sqlState = payload.sqlState;
    }
    if (err.sqlState || typeof err.errno === 'number') {
        err.isDatabaseError = true;
    }
    return err;
};

const normalizeBaseUrl = (baseUrl) => {
    if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
        throw new Error('Proxy base URL must be a non-empty string.');
    }
    return baseUrl.trim().replace(/\/+$/, '');
};

const openEncryptedRequest = ({ baseUrl, pathSuffix, token, payload, options = {}, isStream = false, onPlaintext, onResponse }) => {
    let targetUrl;
    try {
        targetUrl = new URL(`${normalizeBaseUrl(baseUrl)}${pathSuffix}`);
    } catch {
        return Promise.reject(new Error('Invalid proxy URL.'));
    }
    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
        return Promise.reject(new Error('Proxy URL must use http:// or https://.'));
    }

    let sealed;
    try {
        sealed = sealProxyRequest({
            compoundToken: token,
            method: 'POST',
            pathname: targetUrl.pathname,
            bodyObj: payload,
        });
    } catch (err) {
        return Promise.reject(err);
    }

    const lib = targetUrl.protocol === 'https:' ? https : http;
    const useKeepAlive = options.keepAlive !== false;
    const agent = useKeepAlive
        ? (targetUrl.protocol === 'https:' ? sharedHttpsAgent : sharedHttpAgent)
        : false;
    const timeoutMs = Number.isInteger(options.queryTimeout) && options.queryTimeout > 0
        ? options.queryTimeout
        : (Number.isInteger(options.connectTimeout) && options.connectTimeout > 0 ? options.connectTimeout : DEFAULT_TIMEOUT_MS);

    const headers = {
        'Content-Type': ENC_REQ_CONTENT_TYPE,
        'Content-Length': sealed.body.length,
        'Accept': ENC_RES_CONTENT_TYPE,
        'Authorization': sealed.authorization,
        'X-Proxy-Client': CLIENT_VERSION_HEADER,
    };
    if (typeof options.requestId === 'string' && REQUEST_ID_RE.test(options.requestId)) {
        headers['X-Request-ID'] = options.requestId;
    }

    return new Promise((resolve, reject) => {
        let settled = false;
        let deadlineTimer = null;
        const clearDeadline = () => {
            if (deadlineTimer) {
                clearTimeout(deadlineTimer);
                deadlineTimer = null;
            }
        };
        const fail = (err) => {
            if (settled) return;
            settled = true;
            clearDeadline();
            reject(err);
        };
        const succeed = (val) => {
            if (settled) return;
            settled = true;
            clearDeadline();
            resolve(val);
        };

        const req = lib.request({
            hostname: targetUrl.hostname,
            port: targetUrl.port || undefined,
            path: `${targetUrl.pathname}${targetUrl.search}`,
            method: 'POST',
            headers,
            agent,
        }, (res) => {
            const statusCode = res.statusCode || 0;
            const ct = String(res.headers['content-type'] || '').toLowerCase();
            const isEncryptedRes = ct === ENC_RES_CONTENT_TYPE || ct.startsWith(`${ENC_RES_CONTENT_TYPE};`);

            if (onResponse) {
                onResponse(res, req);
            }

            if (isEncryptedRes) {
                let decryptor;
                try {
                    decryptor = createFrameDecryptor({
                        resKey: sealed.resKey,
                        pathname: sealed.pathname,
                        tsStr: sealed.tsStr,
                        nonceHex: sealed.nonceHex,
                        onPlaintext,
                    });
                } catch (err) {
                    res.destroy();
                    return fail(err);
                }

                res.on('data', (chunk) => {
                    if (settled) return;
                    try {
                        decryptor.push(chunk);
                    } catch (err) {
                        res.destroy();
                        fail(err);
                    }
                });

                res.on('error', (err) => fail(err));

                res.on('end', () => {
                    if (settled) return;
                    try {
                        decryptor.end();
                        succeed({ statusCode, encrypted: true });
                    } catch (err) {
                        fail(err);
                    }
                });
                return;
            }

            // Plain JSON or reverse-proxy HTML error response (e.g., 401/413/502/504)
            const chunks = [];
            let receivedBytes = 0;
            const buildPlainError = () => {
                const raw = Buffer.concat(chunks).toString('utf8');
                let parsed = null;
                try {
                    parsed = raw ? JSON.parse(raw) : null;
                } catch {
                    parsed = null;
                }
                if (parsed && typeof parsed === 'object') {
                    return buildProxyError(parsed, statusCode);
                }
                const snippet = raw.replace(/\s+/g, ' ').trim().slice(0, 160);
                return buildProxyError(
                    { error: snippet ? `Proxy HTTP ${statusCode}: ${snippet}` : `Proxy HTTP ${statusCode}` },
                    statusCode
                );
            };
            res.on('data', (chunk) => {
                if (settled) return;
                if (receivedBytes + chunk.length > MAX_PLAIN_ERROR_BYTES) {
                    const remaining = MAX_PLAIN_ERROR_BYTES - receivedBytes;
                    if (remaining > 0) {
                        chunks.push(chunk.subarray(0, remaining));
                        receivedBytes = MAX_PLAIN_ERROR_BYTES;
                    }
                    res.destroy();
                    return fail(buildPlainError());
                }
                chunks.push(chunk);
                receivedBytes += chunk.length;
            });
            res.on('error', (err) => fail(err));
            res.on('end', () => {
                if (settled) return;
                return fail(buildPlainError());
            });
        });

        if (!isStream && timeoutMs > 0) {
            deadlineTimer = setTimeout(() => {
                const err = new Error(`Proxy request timed out after ${timeoutMs}ms`);
                err.code = 'PROXY_TIMEOUT';
                req.destroy(err);
            }, timeoutMs);
            deadlineTimer.unref?.();
        }
        req.setTimeout(timeoutMs, () => {
            const err = new Error(`Proxy request timed out after ${timeoutMs}ms`);
            err.code = 'PROXY_TIMEOUT';
            req.destroy(err);
        });
        req.on('error', (err) => fail(err));
        req.write(sealed.body);
        req.end();
    });
};

const requestJSON = async (baseUrl, pathSuffix, payload, token, options = {}) => {
    const parts = [];
    const { statusCode } = await openEncryptedRequest({
        baseUrl,
        pathSuffix,
        token,
        payload,
        options,
        onPlaintext: (buf) => parts.push(buf),
    });

    const raw = Buffer.concat(parts).toString('utf8');
    let data;
    try {
        data = raw ? JSON.parse(raw) : {};
    } catch {
        throw buildProxyError({ error: 'Invalid JSON inside encrypted proxy response' }, statusCode);
    }
    if (statusCode < 200 || statusCode >= 300 || !data || data.success !== true) {
        throw buildProxyError(data, statusCode);
    }
    return data;
};

/**
 * ProxyConnection mimicking mysql2 connection with dynamic HMAC auth,
 * binary AES-256-GCM encryption, NDJSON streaming, and pinned transactions.
 */
class ProxyConnection extends EventEmitter {
    constructor(token, baseUrl, options = {}) {
        super();
        this.token = token;
        this.baseUrl = normalizeBaseUrl(baseUrl);
        this.options = options;
        this._closed = false;
        this._sessionId = null;
        this._pendingIsolationLevel = null;

        // Sequelize compatibility — never store the secret token in config
        this.pool = new EventEmitter();
        this.pool.setMaxListeners = this.pool.setMaxListeners || (() => { });
        this.threadId = Math.floor(Math.random() * 10000);
        this.config = { host: this.baseUrl, user: 'proxy' };
    }

    _normalizeSQL(sqlOrOptions) {
        let sql;
        if (sqlOrOptions && typeof sqlOrOptions === 'object') {
            sql = sqlOrOptions.sql || sqlOrOptions.query;
        } else {
            sql = sqlOrOptions;
        }
        if (typeof sql !== 'string') {
            throw new Error('SQL must be a string');
        }
        return sql;
    }

    async _executeEncryptedStream(sql, values, onMessage) {
        const payload = { query: sql, values: Array.isArray(values) ? values : [] };
        if (this._sessionId) {
            payload.sessionId = this._sessionId;
        }

        const decoder = new StringDecoder('utf8');
        let lineBuffer = '';
        let errorPayload = null;
        let sawDone = false;
        let statusCode = 200;

        const processLine = (line) => {
            if (!line) return;
            const msg = JSON.parse(line);
            if (msg.t === 'done') {
                sawDone = true;
                return;
            }
            if (msg.t === 'error') {
                errorPayload = msg;
                return;
            }
            onMessage(msg);
        };

        const maxLineBytes = resolveMaxLineBytes(this.options);
        const result = await openEncryptedRequest({
            baseUrl: this.baseUrl,
            pathSuffix: '/execute-sql',
            token: this.token,
            payload,
            options: this.options,
            onPlaintext: (buf, isFinal) => {
                lineBuffer += decoder.write(buf);
                if (isFinal) {
                    lineBuffer += decoder.end();
                }
                let nlIdx;
                while ((nlIdx = lineBuffer.indexOf('\n')) !== -1) {
                    const line = lineBuffer.slice(0, nlIdx);
                    lineBuffer = lineBuffer.slice(nlIdx + 1);
                    if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
                        throw new Error('Proxy response line exceeds maximum allowed size.');
                    }
                    processLine(line);
                }
                if (Buffer.byteLength(lineBuffer, 'utf8') > maxLineBytes) {
                    throw new Error('Proxy response line exceeds maximum allowed size.');
                }
                if (isFinal && lineBuffer.trim().length > 0) {
                    const tail = lineBuffer;
                    lineBuffer = '';
                    processLine(tail);
                }
            },
        });
        statusCode = result.statusCode;

        if (errorPayload) {
            throw buildProxyError(errorPayload, statusCode >= 400 ? statusCode : 400);
        }
        if (statusCode < 200 || statusCode >= 300) {
            throw buildProxyError({ error: `Proxy HTTP ${statusCode}` }, statusCode);
        }
        if (!sawDone) {
            throw new Error('Proxy response stream terminated before completion.');
        }
    }

    /**
     * Stream rows incrementally as a Node Readable (objectMode: true).
     * Emits row objects as data, `'fields'` with metadata, and `'result'` for OkPackets.
     */
    queryStream(sqlOrOptions, values) {
        let sql;
        try {
            if (this._closed) {
                throw new Error('Connection closed');
            }
            sql = this._normalizeSQL(sqlOrOptions);
        } catch (err) {
            const failed = new Readable({ objectMode: true, read() {} });
            process.nextTick(() => failed.destroy(err));
            return failed;
        }

        const payload = { query: sql, values: Array.isArray(values) ? values : [] };
        if (this._sessionId) {
            payload.sessionId = this._sessionId;
        }

        const baseUrl = this.baseUrl;
        const token = this.token;
        const reqOptions = this.options;
        let httpRes = null;
        let httpReq = null;
        let started = false;
        const decoder = new StringDecoder('utf8');
        let lineBuffer = '';
        let errorPayload = null;
        let sawDone = false;

        const maxLineBytes = resolveMaxLineBytes(reqOptions);
        const out = new Readable({
            objectMode: true,
            read() {
                if (httpRes) {
                    httpRes.resume();
                }
                if (started) {
                    return;
                }
                started = true;

                const processLine = (line) => {
                    if (!line || out.destroyed) return;
                    const msg = JSON.parse(line);
                    if (msg.t === 'done') {
                        sawDone = true;
                        return;
                    }
                    if (msg.t === 'error') {
                        errorPayload = msg;
                        return;
                    }
                    if (msg.t === 'fields') {
                        out.emit('fields', msg.fields, msg.s);
                        return;
                    }
                    if (msg.t === 'result') {
                        out.emit('result', msg.d, msg.s);
                        return;
                    }
                    if (msg.t === 'row') {
                        if (!out.push(msg.d) && httpRes) {
                            httpRes.pause();
                        }
                    }
                };

                openEncryptedRequest({
                    baseUrl,
                    pathSuffix: '/execute-sql',
                    token,
                    payload,
                    options: reqOptions,
                    isStream: true,
                    onResponse: (res, req) => {
                        httpRes = res;
                        httpReq = req;
                    },
                    onPlaintext: (buf, isFinal) => {
                        if (out.destroyed) return;
                        lineBuffer += decoder.write(buf);
                        if (isFinal) {
                            lineBuffer += decoder.end();
                        }
                        let nlIdx;
                        while ((nlIdx = lineBuffer.indexOf('\n')) !== -1) {
                            const line = lineBuffer.slice(0, nlIdx);
                            lineBuffer = lineBuffer.slice(nlIdx + 1);
                            if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
                                throw new Error('Proxy response line exceeds maximum allowed size.');
                            }
                            processLine(line);
                        }
                        if (Buffer.byteLength(lineBuffer, 'utf8') > maxLineBytes) {
                            throw new Error('Proxy response line exceeds maximum allowed size.');
                        }
                        if (isFinal && lineBuffer.trim().length > 0) {
                            const tail = lineBuffer;
                            lineBuffer = '';
                            processLine(tail);
                        }
                    },
                }).then(({ statusCode }) => {
                    if (out.destroyed) return;
                    if (errorPayload) {
                        out.destroy(buildProxyError(errorPayload, statusCode >= 400 ? statusCode : 400));
                        return;
                    }
                    if (statusCode < 200 || statusCode >= 300) {
                        out.destroy(buildProxyError({ error: `Proxy HTTP ${statusCode}` }, statusCode));
                        return;
                    }
                    if (!sawDone) {
                        out.destroy(new Error('Proxy response stream terminated before completion.'));
                        return;
                    }
                    out.push(null);
                }).catch((err) => {
                    if (!out.destroyed) {
                        out.destroy(err);
                    }
                });
            },
            destroy(err, cb) {
                if (httpRes && !httpRes.destroyed) {
                    httpRes.destroy();
                }
                if (httpReq && !httpReq.destroyed) {
                    httpReq.destroy();
                }
                cb(err);
            },
        });

        return out;
    }

    async _runInterceptedTx(sql) {
        const isoMatch = SET_ISOLATION_RE.exec(sql);
        if (isoMatch) {
            this._pendingIsolationLevel = isoMatch[1].replace(/\s+/g, ' ').toUpperCase();
            return [[], []];
        }
        if (START_TX_RE.test(sql)) {
            const iso = this._pendingIsolationLevel;
            this._pendingIsolationLevel = null;
            await this.beginTransaction(iso);
            return [[], []];
        }
        if (UNSUPPORTED_START_TX_RE.test(sql)) {
            throw new Error('Unsupported START TRANSACTION modifier over proxy; use plain START TRANSACTION or transaction()');
        }
        if (COMMIT_TX_RE.test(sql) && this._sessionId) {
            await this.commit();
            return [[], []];
        }
        if (ROLLBACK_TX_RE.test(sql) && this._sessionId) {
            await this.rollback();
            return [[], []];
        }
        return null;
    }

    query(sqlOrOptions, values, callback) {
        if (typeof values === 'function') {
            callback = values;
            values = [];
        }

        const queryWrapper = new EventEmitter();
        queryWrapper.setMaxListeners = () => queryWrapper;

        let queryPromise;
        try {
            if (this._closed) {
                throw new Error('Connection closed');
            }
            const sql = this._normalizeSQL(sqlOrOptions);
            queryPromise = this._runInterceptedTx(sql).then(async (txResult) => {
                if (txResult !== null) {
                    return txResult;
                }
                const stmts = [];
                await this._executeEncryptedStream(sql, values, (msg) => {
                    if (msg.t === 'fields') {
                        stmts[msg.s] = {
                            isHeader: msg.fields === null,
                            fields: msg.fields,
                            rows: msg.fields === null ? undefined : [],
                        };
                    } else if (msg.t === 'row') {
                        if (!stmts[msg.s]) {
                            stmts[msg.s] = { isHeader: false, fields: [], rows: [] };
                        }
                        stmts[msg.s].rows.push(msg.d);
                    } else if (msg.t === 'result') {
                        stmts[msg.s] = {
                            isHeader: true,
                            fields: null,
                            rows: msg.d,
                        };
                    }
                });
                if (stmts.length === 0) {
                    return [[], []];
                }
                if (stmts.length === 1) {
                    return [stmts[0].rows ?? [], stmts[0].fields ?? []];
                }
                return [
                    stmts.map((s) => (s ? (s.rows ?? []) : [])),
                    stmts.map((s) => (s ? (s.fields ?? null) : null)),
                ];
            });
        } catch (err) {
            queryPromise = Promise.reject(err);
        }

        queryPromise.then(([rows, fields]) => {
            if (callback) callback(null, rows, fields);
            queryWrapper.emit('end', rows, fields);
        }).catch((err) => {
            // Never emit 'error' on ProxyConnection itself — avoids crashing processes without a listener
            if (callback) callback(err);
            if (queryWrapper.listenerCount('error') > 0) {
                queryWrapper.emit('error', err);
            }
        });

        queryWrapper.promise = () => queryPromise;
        return queryWrapper;
    }

    execute(sql, values, callback) {
        return this.query(sql, values, callback);
    }

    beginTransaction(isolationLevelOrCallback, maybeCallback) {
        let isolationLevel = null;
        let callback = maybeCallback;
        if (typeof isolationLevelOrCallback === 'function') {
            callback = isolationLevelOrCallback;
        } else if (typeof isolationLevelOrCallback === 'string') {
            isolationLevel = isolationLevelOrCallback;
        }

        if (this._sessionId) {
            const err = new Error('A transaction is already active on this connection');
            if (callback) return callback(err);
            return Promise.reject(err);
        }

        const body = isolationLevel ? { isolationLevel } : {};
        const promise = requestJSON(this.baseUrl, '/transaction/start', body, this.token, this.options)
            .then((data) => {
                if (!data.sessionId) {
                    throw new Error('Proxy did not return a transaction sessionId');
                }
                this._sessionId = data.sessionId;
                return data.sessionId;
            });

        if (callback) {
            promise.then((id) => callback(null, id)).catch(callback);
            return;
        }
        return promise;
    }

    commit(callback) {
        if (!this._sessionId) {
            const err = new Error('No active transaction');
            if (callback) return callback(err);
            return Promise.reject(err);
        }

        const sessionId = this._sessionId;
        const promise = requestJSON(this.baseUrl, '/transaction/commit', { sessionId }, this.token, this.options)
            .then(() => {
                this._sessionId = null;
            }, (err) => {
                if (err.statusCode === 404) {
                    this._sessionId = null;
                }
                throw err;
            });

        if (callback) {
            promise.then(() => callback(null)).catch(callback);
            return;
        }
        return promise;
    }

    rollback(callback) {
        if (!this._sessionId) {
            const err = new Error('No active transaction');
            if (callback) return callback(err);
            return Promise.reject(err);
        }

        const sessionId = this._sessionId;
        const promise = requestJSON(this.baseUrl, '/transaction/rollback', { sessionId }, this.token, this.options)
            .then(() => {
                this._sessionId = null;
            }, (err) => {
                if (err.statusCode === 404) {
                    this._sessionId = null;
                }
                throw err;
            });

        if (callback) {
            promise.then(() => callback(null)).catch(callback);
            return;
        }
        return promise;
    }

    async end(callback) {
        if (!this._closed && this._sessionId) {
            try {
                await this.rollback();
            } catch {
                this._sessionId = null;
            }
        }
        this._closed = true;
        this.emit('end');
        if (callback) callback(null);
    }

    release() {
        return this.end();
    }
}

/**
 * ProxyPool mimicking mysql2 pool. Always resolves token dynamically.
 */
class ProxyPool {
    constructor(tokenProvider, baseUrl, options = {}) {
        this.tokenProvider = tokenProvider;
        this.baseUrl = normalizeBaseUrl(baseUrl);
        this.options = options;
    }

    _resolveToken() {
        return typeof this.tokenProvider === 'function' ? this.tokenProvider() : this.tokenProvider;
    }

    getConnection(callback) {
        const conn = new ProxyConnection(this._resolveToken(), this.baseUrl, this.options);
        if (callback) callback(null, conn);
        return Promise.resolve(conn);
    }

    query(sql, values, callback) {
        const conn = new ProxyConnection(this._resolveToken(), this.baseUrl, this.options);
        return conn.query(sql, values, callback);
    }

    queryStream(sql, values) {
        const conn = new ProxyConnection(this._resolveToken(), this.baseUrl, this.options);
        return conn.queryStream(sql, values);
    }

    end(callback) {
        if (callback) callback(null);
        return Promise.resolve();
    }
}

class ProxyConnectionManager {
    constructor(dialect, sequelize, tokenProvider, baseUrl, options = {}) {
        this.sequelize = sequelize;
        this.dialect = dialect;
        this.tokenProvider = tokenProvider;
        this.baseUrl = normalizeBaseUrl(baseUrl);
        this.options = options;
        this.pool = new ProxyPool(() => this.resolveToken(), this.baseUrl, this.options);
    }

    resolveToken() {
        return typeof this.tokenProvider === 'function'
            ? this.tokenProvider()
            : this.tokenProvider;
    }

    async connect() {
        return new ProxyConnection(this.resolveToken(), this.baseUrl, this.options);
    }

    async disconnect(connection) {
        if (connection && connection.end) {
            await connection.end();
        }
    }

    async validate(connection) {
        return !!connection && !connection._closed;
    }

    getConnection() {
        return this.connect();
    }

    releaseConnection(connection) {
        return this.disconnect(connection);
    }
}

module.exports = ProxyConnectionManager;
module.exports.ProxyConnection = ProxyConnection;
module.exports.ProxyPool = ProxyPool;
module.exports.openEncryptedRequest = openEncryptedRequest;
module.exports.requestJSON = requestJSON;
