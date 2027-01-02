'use strict';

const { Readable } = require('stream');
const sqlstring = require('./SqlString');

class SequelizeConnectionError extends Error {
    constructor(message) {
        super(message);
        this.name = this.constructor.name;
        Error.captureStackTrace(this, this.constructor);
    }
}

const CLOSED_CM_RE = /connection manager was closed/i;

class MySqlUtil {
    /**
     * Initialized connection mapped to mysql1-compatible functions.
     *
     * @param {object} connection sequelize connection instance.
     * @param {object|null} trans_id sequelize transaction instance.
     * @param {object} [options] internal lifecycle options (`reacquire`, `isClosed`).
     */
    constructor(connection, trans_id, options = {}) {
        this.connection = connection;
        this.trans_id = trans_id || null;
        this._reacquire = typeof options.reacquire === 'function' ? options.reacquire : null;
        this._isClosed = typeof options.isClosed === 'function' ? options.isClosed : null;
        return this;
    }

    _ensureConnection() {
        if (!this.trans_id && this._reacquire && (!this.connection || (this._isClosed && this._isClosed(this.connection)))) {
            this.connection = this._reacquire();
        }
        if (!this.connection) {
            throw new SequelizeConnectionError('Connection not established.');
        }
        return this.connection;
    }

    escapeId(...params) {
        return sqlstring.escapeId(...params);
    }

    escape(...params) {
        return sqlstring.escape(...params);
    }

    format(...params) {
        return sqlstring.format(...params);
    }

    raw(sql) {
        return sqlstring.raw(sql);
    }

    /**
     * Execute SQL and return rows / ResultSetHeader (matching v2.2.0 format
     * without the legacy `SELECT 1;` prepend hack).
     */
    async querySync(sql, ...params) {
        this._ensureConnection();
        const { sqlQuery, options } = this._createQuery(sql, params);
        if (this.trans_id) {
            options.transaction = this.trans_id;
        }
        try {
            const [results] = await this.connection.query(sqlQuery, options);
            return results;
        } catch (err) {
            if (!this.trans_id && this._reacquire && CLOSED_CM_RE.test(err?.message || '')) {
                this.connection = this._reacquire();
                const [results] = await this.connection.query(sqlQuery, options);
                return results;
            }
            throw err;
        }
    }

    /**
     * Stream rows incrementally as a Node Readable (objectMode: true).
     * Uses encrypted NDJSON streaming directly over database-proxy when using
     * ProxyConnectionManager, or raw mysql2 `.stream()` for direct connections.
     */
    queryStream(sql, ...params) {
        try {
            this._ensureConnection();
        } catch (err) {
            const failed = new Readable({ objectMode: true, read() {} });
            process.nextTick(() => failed.destroy(err));
            return failed;
        }

        const { sqlQuery } = this._createQuery(sql, params);
        let cm = this.connection.connectionManager;

        // Proxy path: delegate directly to ProxyConnection.queryStream()
        if (cm && cm.pool && typeof cm.pool.queryStream === 'function') {
            if (this.trans_id && this.trans_id.connection && typeof this.trans_id.connection.queryStream === 'function') {
                return this.trans_id.connection.queryStream(sqlQuery, []);
            }
            return cm.pool.queryStream(sqlQuery, []);
        }

        // Direct MySQL path: stream from underlying callback mysql2 connection
        const txConn = this.trans_id && this.trans_id.connection ? this.trans_id.connection : null;
        const self = this;
        let acquiredConn = null;
        let innerStream = null;
        let started = false;

        const releaseIfOwned = () => {
            if (acquiredConn && cm && typeof cm.releaseConnection === 'function') {
                const toRelease = acquiredConn;
                acquiredConn = null;
                Promise.resolve(cm.releaseConnection(toRelease)).catch(() => {});
            }
        };

        const out = new Readable({
            objectMode: true,
            read() {
                if (innerStream) {
                    innerStream.resume();
                }
                if (started) {
                    return;
                }
                started = true;

                const getConn = txConn
                    ? Promise.resolve(txConn)
                    : cm.getConnection({ type: 'READ' }).catch((err) => {
                        if (!self.trans_id && self._reacquire && CLOSED_CM_RE.test(err?.message || '')) {
                            self.connection = self._reacquire();
                            cm = self.connection.connectionManager;
                            return cm.getConnection({ type: 'READ' });
                        }
                        throw err;
                    }).then((c) => {
                        acquiredConn = c;
                        return c;
                    });

                getConn.then((conn) => {
                    if (out.destroyed) {
                        releaseIfOwned();
                        return;
                    }
                    const rawConn = conn && conn.connection ? conn.connection : conn;
                    const q = rawConn.query(sqlQuery);
                    innerStream = q.stream({ objectMode: true });
                    innerStream.on('fields', (fields) => out.emit('fields', fields));
                    innerStream.on('result', (res) => out.emit('result', res));
                    innerStream.on('data', (row) => {
                        if (!out.push(row)) {
                            innerStream.pause();
                        }
                    });
                    innerStream.on('end', () => {
                        releaseIfOwned();
                        if (!out.destroyed) out.push(null);
                    });
                    innerStream.on('error', (err) => {
                        releaseIfOwned();
                        if (!out.destroyed) out.destroy(err);
                    });
                }).catch((err) => {
                    releaseIfOwned();
                    if (!out.destroyed) out.destroy(err);
                });
            },
            destroy(err, cb) {
                if (innerStream && !innerStream.destroyed) {
                    innerStream.destroy();
                }
                releaseIfOwned();
                cb(err);
            },
        });

        return out;
    }

    async beginTransactionSync(isolationLevel = 'READ COMMITTED') {
        this._ensureConnection();
        let transId;
        try {
            transId = await this.connection.transaction({ isolationLevel });
        } catch (err) {
            if (!this.trans_id && this._reacquire && CLOSED_CM_RE.test(err?.message || '')) {
                this.connection = this._reacquire();
                transId = await this.connection.transaction({ isolationLevel });
            } else {
                throw err;
            }
        }
        return new MySqlUtil(this.connection, transId);
    }

    async commitSync() {
        if (!this.trans_id) {
            throw new SequelizeConnectionError('Transaction not initiated use beginTransaction before commit.');
        }
        return await this.trans_id.commit();
    }

    async rollbackSync() {
        if (!this.trans_id) {
            throw new SequelizeConnectionError('Transaction not initiated use beginTransaction before rollback.');
        }
        return await this.trans_id.rollback();
    }

    query(sql, ...params) {
        const hasCallback = typeof params[params.length - 1] === 'function';
        const callback = hasCallback ? params.pop() : null;
        this.querySync(sql, ...params).then(
            (results) => {
                if (callback) callback(false, results);
            },
            (error) => {
                if (callback) callback(error);
            }
        );
    }

    beginTransaction(callback) {
        this.beginTransactionSync().then(
            (trans_conn) => {
                if (callback) callback(false, trans_conn);
            },
            (error) => {
                if (callback) callback(error);
            }
        );
    }

    commit(callback) {
        this.commitSync().then(
            () => {
                if (callback) callback();
            },
            (error) => {
                if (callback) callback(error);
            }
        );
    }

    rollback(callback) {
        this.rollbackSync().then(
            () => {
                if (callback) callback();
            },
            (error) => {
                if (callback) callback(error);
            }
        );
    }

    _createQuery(sql, values) {
        const options = {};
        if (typeof sql === 'string') {
            options.sql = sql;
        } else if (sql && typeof sql === 'object') {
            for (const prop of Object.keys(sql)) {
                options[prop] = sql[prop];
            }
        }
        const queryTypes = this.connection?.Sequelize?.QueryTypes;
        const formattedValues = options.values !== undefined
            ? options.values
            : (values.length === 0 ? undefined : (values.length === 1 ? values[0] : values));
        let sqlQuery = this.format(options.sql, formattedValues, options.stringifyObjects);
        // Work around Sequelize v6 MySQLQuery.formatResults() checking isInsertQuery()
        // (sql.toLowerCase().startsWith("insert into")) before isRawQuery(), which turns
        // single INSERT results into bare insertId and multi-statement INSERTs into null.
        if (typeof sqlQuery === 'string' && /^\s*insert\s+into\b/i.test(sqlQuery)) {
            sqlQuery = `/*raw*/ ${sqlQuery.trimStart()}`;
        }
        return {
            // Never pass raw user-controlled objects into `SET ?` without allowlisting keys.
            // Scalar `?` placeholders default to stringifyObjects=true in SqlString.format().
            sqlQuery,
            options: {
                raw: true,
                type: queryTypes ? queryTypes.RAW : 'RAW',
                nest: options.nestTables || false,
                transaction: options.transaction || null,
            },
        };
    }
}

module.exports = MySqlUtil;
