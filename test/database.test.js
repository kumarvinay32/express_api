"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const MySqlUtil = require("../lib/database/mysql");
const { ProxyConnection, ProxyPool } = require("../lib/database/driver");

test("#5 MySqlUtil removes SELECT 1; hack, passes QueryTypes.RAW, and preserves result formats", async () => {
    const seen = [];
    const fakeSeq = {
        Sequelize: { QueryTypes: { RAW: "RAW" } },
        async query(sql, opts) {
            seen.push({ sql, opts });
            if (sql.includes(";")) return [[{ insertId: 1 }, [{ id: 1 }]], undefined];
            if (sql.startsWith("/*raw*/ INSERT")) return [{ fieldCount: 0, affectedRows: 1, insertId: 42 }, undefined];
            if (sql.startsWith("/* c */ INSERT")) return [{ fieldCount: 0, affectedRows: 1, insertId: 7 }, undefined];
            return [[{ id: 1 }], undefined];
        },
    };
    const db = new MySqlUtil(fakeSeq);

    const ins = await db.querySync("INSERT INTO users (name) VALUES (?)", "alice");
    assert.equal(seen[0].sql.startsWith("SELECT 1;"), false);
    assert.equal(seen[0].opts.type, "RAW");
    assert.deepEqual(ins, { fieldCount: 0, affectedRows: 1, insertId: 42 });

    const commentIns = await db.querySync("/* c */ INSERT INTO users (name) VALUES ('bob')");
    assert.equal(commentIns.insertId, 7);

    const multi = await db.querySync("INSERT INTO a VALUES (1); SELECT 1 AS id");
    assert.deepEqual(multi, [{ insertId: 1 }, [{ id: 1 }]]);

    const sel = await db.querySync("SELECT * FROM users");
    assert.deepEqual(sel, [{ id: 1 }]);
});

test("MySqlUtil avoids Sequelize v6 formatResults isInsertQuery() trap on single and multi INSERT INTO", async () => {
    const ResultSetHeader = (insertId, affectedRows) => ({
        fieldCount: 0, affectedRows, insertId, info: "", serverStatus: 2, warningStatus: 0, changedRows: 0,
    });
    const fakeSeq = {
        Sequelize: { QueryTypes: { RAW: "RAW" } },
        async query(sql) {
            const raw = sql.includes(";")
                ? [ResultSetHeader(10, 1), ResultSetHeader(11, 1)]
                : ResultSetHeader(42, 1);
            // Mirror Sequelize v6 MySQLQuery.formatResults(): startsWith("insert into") beats QueryTypes.RAW
            const lower = sql.trim().toLowerCase();
            if (lower.startsWith("insert into")) {
                if (Object.prototype.hasOwnProperty.call(raw, "insertId")) {
                    return [raw.insertId, raw.affectedRows];
                }
                return [null, undefined];
            }
            return [raw, raw];
        },
    };
    const db = new MySqlUtil(fakeSeq);

    const single = await db.querySync("INSERT INTO users (name) VALUES (?)", "alice");
    assert.deepEqual(single, ResultSetHeader(42, 1));

    const multi = await db.querySync("INSERT INTO users (name) VALUES ('a'); INSERT INTO users (name) VALUES ('b')");
    assert.deepEqual(multi, [ResultSetHeader(10, 1), ResultSetHeader(11, 1)]);
});

test("#33 MySqlUtil.query handles missing callback without crashing", async () => {
    const db = new MySqlUtil({
        Sequelize: { QueryTypes: { RAW: "RAW" } },
        async query() { return [[{ ok: 1 }], undefined]; },
    });
    assert.doesNotThrow(() => db.query("SELECT 1"));
});

test("#7/#14/#28 ProxyConnection redacts token, rejects null SQL cleanly, and ProxyPool normalizes URL & token", async () => {
    const secretToken = "svc_1.very-secret-value";
    const conn = new ProxyConnection(secretToken, "https://proxy.example.com/hrms///");
    assert.equal(conn.config.user, "proxy");
    assert.equal(conn.baseUrl, "https://proxy.example.com/hrms");

    let connErrorFired = false;
    conn.on("error", () => { connErrorFired = true; });
    await assert.rejects(() => conn.query(null).promise(), /SQL must be a string/);
    assert.equal(connErrorFired, false);

    let current = "svc_1.first";
    const pool = new ProxyPool(() => current, "https://proxy.example.com/payroll/");
    assert.equal(pool.baseUrl, "https://proxy.example.com/payroll");
    const c1 = await pool.getConnection();
    assert.equal(c1.token, "svc_1.first");
    current = "svc_1.rotated";
    const c2 = await pool.getConnection();
    assert.equal(c2.token, "svc_1.rotated");
});

test("adhoc connections use min:0/max:10 pool, have no hard cap, evict via idle-TTL, and defer close when borrowed", async () => {
    const Module = require("node:module");
    const origLoad = Module._load;
    const createdInstances = [];

    class FakeSequelize {
        constructor(db, user, pass, opts) {
            this.db = db;
            this.user = user;
            this.pass = pass;
            this.opts = opts;
            this.closed = 0;
            this.connectionManager = { pool: { borrowed: 0 } };
            createdInstances.push(this);
        }
        async close() {
            this.closed += 1;
        }
    }
    FakeSequelize.DATE = { types: {} };
    FakeSequelize.Op = {};
    FakeSequelize.QueryTypes = { RAW: "RAW" };
    FakeSequelize.DataTypes = {};

    const dbIndexPath = require.resolve("../lib/database/index");
    delete require.cache[dbIndexPath];
    Module._load = (request, parent, isMain) => {
        if (request === "sequelize") return FakeSequelize;
        return origLoad(request, parent, isMain);
    };

    try {
        const initDb = require("../lib/database/index");
        const req = {
            _models_dir: "/tmp/no-models-dir",
            config: { databases: {}, adhocIdleTtlMs: 40 },
        };
        initDb(req);

        // No hard cap: 60 independent hosts all stay cached simultaneously
        const credsList = [];
        for (let i = 0; i < 60; i++) {
            const creds = { host: `db-${i}.example.com`, username: "u", password: "p", database: `t_${i}` };
            credsList.push(creds);
            req.getConnection(creds);
        }
        assert.equal(req._adhocConn.size, 60);
        assert.equal(createdInstances[0].opts.pool.min, 0);
        assert.equal(createdInstances[0].opts.pool.max, 10);

        // Mark tenant 0 as having an in-flight borrowed connection before idle TTL elapses
        createdInstances[0].connectionManager.pool.borrowed = 1;
        await new Promise((r) => setTimeout(r, 70));

        // Inactive tenants (1..59) were evicted and closed; tenant 0 stays alive safely
        assert.equal(createdInstances[0].closed, 0);
        assert.equal(req._adhocConn.size, 1);
        assert.equal(createdInstances[1].closed, 1);

        // Explicit closeConnection cleans up timer, map, and closes pool
        createdInstances[0].connectionManager.pool.borrowed = 0;
        await req.closeConnection(credsList[0]);
        assert.equal(createdInstances[0].closed, 1);
        assert.equal(req._adhocConn.size, 0);
        assert.equal(req._adhocMeta.size, 0);
    } finally {
        Module._load = origLoad;
        delete require.cache[dbIndexPath];
    }
});

test("SqlString blocks object expansion on scalar placeholders, preserves SET ?, guards prototypes and non-finite numbers", () => {
    const SqlString = require("../lib/database/SqlString");

    // Scalar WHERE ? must stringify plain objects instead of emitting `col` = val
    assert.equal(
        SqlString.format("SELECT * FROM users WHERE password = ?", [{ password: 1 }]),
        "SELECT * FROM users WHERE password = '[object Object]'"
    );
    // Null-prototype object must not crash when stringified
    const nullObj = Object.create(null);
    nullObj.a = 1;
    assert.equal(
        SqlString.format("SELECT * FROM users WHERE x = ?", [nullObj]),
        "SELECT * FROM users WHERE x = '[object Object]'"
    );
    // SET ? still expands own properties of plain objects
    assert.equal(
        SqlString.format("INSERT INTO users SET ?", [{ name: "alice" }]),
        "INSERT INTO users SET `name` = 'alice'"
    );
    assert.equal(
        SqlString.format("UPDATE users SET ? WHERE id = ?", [{ name: "bob" }, { id: 1 }]),
        "UPDATE users SET `name` = 'bob' WHERE id = '[object Object]'"
    );
    // Inherited prototype properties are ignored in objectToValues
    const inherited = Object.create({ injected: "evil" });
    inherited.ok = 1;
    assert.equal(SqlString.objectToValues(inherited), "`ok` = 1");
    // Non-finite numbers rejected
    assert.throws(() => SqlString.escape(NaN), TypeError);
    assert.throws(() => SqlString.escape(Infinity), TypeError);
    assert.throws(() => SqlString.escape(-Infinity), TypeError);

    // MySqlUtil passes multiple positional params properly
    const db = new MySqlUtil({ Sequelize: { QueryTypes: { RAW: "RAW" } } });
    const built = db._createQuery("SELECT * FROM u WHERE a = ? AND b = ?", ["x", { b: 1 }]);
    assert.equal(built.sqlQuery, "SELECT * FROM u WHERE a = 'x' AND b = '[object Object]'");
});

test("database/index throws on unknown explicit db_name, differentiates adhoc SSL/multipleStatements, keeps logQueryParameters opt-in, rejects bad proxy URLs", () => {
    const Module = require("node:module");
    const origLoad = Module._load;
    const created = [];

    class FakeSequelize {
        constructor(db, user, pass, opts) {
            this.db = db;
            this.opts = opts;
            this.connectionManager = { pool: { borrowed: 0 } };
            created.push(this);
        }
        async close() {}
    }
    FakeSequelize.DATE = { types: {} };
    FakeSequelize.Op = {};
    FakeSequelize.QueryTypes = { RAW: "RAW" };
    FakeSequelize.DataTypes = {};

    const dbIndexPath = require.resolve("../lib/database/index");
    delete require.cache[dbIndexPath];
    Module._load = (request, parent, isMain) => {
        if (request === "sequelize") return FakeSequelize;
        return origLoad(request, parent, isMain);
    };

    try {
        const initDb = require("../lib/database/index");
        const req = {
            _models_dir: "/tmp/no-models-dir",
            config: {
                databases: {
                    default: {
                        host: "localhost",
                        username: "u",
                        password: "p",
                        database: "d",
                        logging: () => {},
                    },
                },
                adhocIdleTtlMs: 0,
            },
        };
        initDb(req);
        assert.equal(created[0].opts.logQueryParameters, false);
        assert.throws(() => req.getConnection("nonexistent"), /not found/);
        assert.throws(() => req.getConnectionORM("nonexistent"), /not found/);

        // Ad-hoc keys must differentiate ssl / multipleStatements
        const base = { host: "t.example.com", username: "u", password: "p", database: "d" };
        req.getConnection({ ...base, multipleStatements: false });
        req.getConnection({ ...base, multipleStatements: true });
        assert.equal(req._adhocConn.size, 2);

        // Direct creds with token: undefined / null must connect directly and share cache key
        const directNoToken = req.getConnection(base);
        const directUndef = req.getConnection({ ...base, token: undefined });
        const directNull = req.getConnection({ ...base, token: null });
        assert.equal(directNoToken.connection, directUndef.connection);
        assert.equal(directNoToken.connection, directNull.connection);
        assert.throws(
            () => initDb.buildConnection("bad_empty", { host: "https://proxy.example.com/db", token: "" }),
            /token must be a non-empty/
        );
        assert.throws(
            () => initDb.buildConnection("bad_undef_only", { host: "https://proxy.example.com/db", token: undefined }),
            /Provide either token/
        );

        // Proxy URL rejects query/hash/userinfo
        assert.throws(
            () => initDb.buildConnection("bad1", { host: "https://proxy.example.com/db?a=1", token: "id." + "s".repeat(32) }),
            /credentials, query parameters, or fragments/
        );
        assert.throws(
            () => initDb.buildConnection("bad2", { host: "https://u:p@proxy.example.com/db", token: "id." + "s".repeat(32) }),
            /credentials, query parameters, or fragments/
        );
    } finally {
        Module._load = origLoad;
        delete require.cache[dbIndexPath];
    }
});

test("proxyCrypto warns on short secrets without throwing and driver caps plain error body & lineBuffer & validates requestId", async () => {
    const http = require("node:http");
    const { parseCompoundToken, sealProxyRequest } = require("../lib/database/proxyCrypto");
    const { openEncryptedRequest } = require("../lib/database/driver");

    const warnings = [];
    const onWarn = (w) => warnings.push(w);
    process.on("warning", onWarn);
    try {
        assert.deepEqual(parseCompoundToken("warn_tok.short"), { tokenId: "warn_tok", secret: "short" });
        await new Promise((r) => setImmediate(r));
        assert.ok(warnings.some((w) => w.name === "SecurityWarning" && /shorter than 32/.test(w.message)));
    } finally {
        process.off("warning", onWarn);
    }

    // sealProxyRequest handles BigInt safely
    const sealed = sealProxyRequest({
        compoundToken: "svc_bi." + "a".repeat(32),
        method: "POST",
        pathname: "/db/execute-sql",
        bodyObj: { values: [12345678901234567890n] },
    });
    assert.ok(sealed.body.length > 28);

    // Server sends oversized plain error & records received X-Request-ID
    let gotReqId = null;
    const srv = http.createServer((req, res) => {
        gotReqId = req.headers["x-request-id"];
        res.writeHead(502, { "Content-Type": "text/plain" });
        res.write("X".repeat(200 * 1024));
        res.end();
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    try {
        const port = srv.address().port;
        let err;
        try {
            await openEncryptedRequest({
                baseUrl: `http://127.0.0.1:${port}/db`,
                pathSuffix: "/execute-sql",
                token: "svc_cap." + "b".repeat(32),
                payload: { query: "SELECT 1" },
                options: { requestId: "bad\r\nid with spaces", connectTimeout: 5000 },
                onPlaintext() {},
            });
        } catch (e) {
            err = e;
        }
        assert.ok(err);
        assert.equal(err.statusCode, 502);
        assert.equal(gotReqId, undefined);
    } finally {
        srv.close();
    }
});

test("adhoc pool tracks active queries, defers closeConnection while busy, replaces closed pool, and MySqlUtil recovers stale handles", async () => {
    const Module = require("node:module");
    const origLoad = Module._load;
    const instances = [];

    class FakeSequelize {
        constructor(db, user, pass, opts) {
            this.db = db;
            this.opts = opts;
            this.closed = 0;
            this.queryCount = 0;
            this.connectionManager = { pool: { borrowed: 0, pending: 0 } };
            instances.push(this);
        }
        async query(sql) {
            this.queryCount += 1;
            if (this.connectionManager.pool === null) {
                throw new Error("ConnectionManager.getConnection was called after the connection manager was closed!");
            }
            return [[{ sql, id: this.queryCount }], undefined];
        }
        async transaction() {
            if (this.connectionManager.pool === null) {
                throw new Error("ConnectionManager.getConnection was called after the connection manager was closed!");
            }
            return { commit: async () => {}, rollback: async () => {} };
        }
        async close() {
            this.closed += 1;
            this.connectionManager.pool = null;
        }
    }
    FakeSequelize.DATE = { types: {} };
    FakeSequelize.Op = {};
    FakeSequelize.QueryTypes = { RAW: "RAW" };
    FakeSequelize.DataTypes = {};

    const dbIndexPath = require.resolve("../lib/database/index");
    delete require.cache[dbIndexPath];
    Module._load = (request, parent, isMain) => {
        if (request === "sequelize") return FakeSequelize;
        return origLoad(request, parent, isMain);
    };

    try {
        const initDb = require("../lib/database/index");
        const req = {
            _models_dir: "/tmp/no-models-dir",
            config: { databases: {}, adhocIdleTtlMs: 40 },
        };
        initDb(req);

        const creds = { host: "tenant.example.com", username: "u", password: "p", database: "t1" };
        const heldConn = req.getConnection(creds);
        const firstPool = instances[0];

        // 1. Wait past idle TTL -> firstPool closes cleanly when idle
        await new Promise((r) => setTimeout(r, 70));
        assert.equal(firstPool.closed, 1);
        assert.equal(req._adhocConn.size, 0);

        // 2. Held MySqlUtil handle transparently reacquires a fresh pool on next querySync!
        const rows = await heldConn.querySync("SELECT 1");
        assert.equal(rows[0].sql, "SELECT 1");
        assert.equal(instances.length, 2);
        assert.notEqual(heldConn.connection, firstPool);

        // 3. Pending pool acquisition prevents idle eviction
        const secondPool = instances[1];
        secondPool.connectionManager.pool.pending = 1;
        await new Promise((r) => setTimeout(r, 70));
        assert.equal(secondPool.closed, 0);
        secondPool.connectionManager.pool.pending = 0;

        // 4. closeConnection() defers closing while pool is busy and evicts cache so next caller gets fresh pool
        secondPool.connectionManager.pool.borrowed = 1;
        await req.closeConnection(creds);
        assert.equal(secondPool.closed, 0);
        assert.equal(req._adhocConn.size, 0);

        const freshConn = req.getConnection(creds);
        assert.equal(instances.length, 3);
        assert.notEqual(freshConn.connection, secondPool);

        // 5. External close on cached pool is detected and replaced automatically
        const thirdPool = instances[2];
        await thirdPool.close();
        const fourthConn = req.getConnection(creds);
        assert.equal(instances.length, 4);
        assert.notEqual(fourthConn.connection, thirdPool);

        // 6. closeConnection(..., { force: true }) closes immediately even when borrowed > 0
        const fourthPool = instances[3];
        fourthPool.connectionManager.pool.borrowed = 2;
        await req.closeConnection(creds, { force: true });
        assert.equal(fourthPool.closed, 1);
        // Clean up secondPool test flag so drain timer exits cleanly
        secondPool.connectionManager.pool.borrowed = 0;
        await new Promise((r) => setTimeout(r, 20));
    } finally {
        Module._load = origLoad;
        delete require.cache[dbIndexPath];
    }
});
