# AI Agent Guide — @krvinay/express_api (v3.0.0)

This guide tells AI coding agents how to write APIs using the `@krvinay/express_api` **v3.0.0** framework. Follow these patterns, conventions, and security rules exactly when generating route handlers, models, helpers, configs, and activities.

---

## Project Structure

```
project-root/
├── src/
│   ├── activities/           # Background thread functions
│   │   └── index.js
│   ├── config/
│   │   ├── appConfig.js      # Main config — bindings, CORS, lang, flags, loggers
│   │   └── database.js       # Database config (reads credentials from process.env)
│   ├── helpers/
│   │   ├── authenticate.js   # Authentication middleware mounted in routes/index
│   │   └── index.js          # Helper class extending @krvinay/express_api/util
│   ├── lang/
│   │   ├── en.js             # English i18n keys
│   │   └── hi.js             # Hindi i18n keys
│   ├── logs/                 # Log files written by req.writeLog (contained strictly here)
│   ├── models/
│   │   ├── datasource/
│   │   │   └── <db_name>/    # One folder per database
│   │   │       ├── User.js   # Sequelize model file
│   │   │       └── init-models.js  # Optional: bulk model loader
│   │   └── index.js          # Standalone database export (@krvinay/express_api/mysql)
│   └── routes/
│       └── index.js          # All route definitions
├── server.js                 # Entry point
└── .env                      # NODE_ENV, PORT, SRC, APP_ROOT, EXPRESS_API_MAX_THREADS, DB_*
```

File extensions inside `src/` are `.js` in JavaScript projects and `.ts` in TypeScript projects. The framework loads `.js`, `.cjs`, `.ts`, and `.cts` interchangeably (`module.exports = …` and `export default …` both work). In TypeScript projects, type route handlers with `Request`, `Response`, `NextFunction` from `express`; the package augments `Request`.

---

## The `req` Object

| Property | Type | Description |
|---|---|---|
| `req.data` | `object` | Merged `{ ...req.query, ...req.body }` — **body takes precedence over query** so URL query strings cannot override POST fields |
| `req.getConnection(db_name?\|credentials?)` | function | *(Requires `bindDatabase: true`)* Returns a `MySqlUtil` instance for raw SQL (`querySync`, `queryStream`, `query`, transactions). Accepts a configured `db_name` or ad-hoc credentials. Raw Sequelize instance is available via `.connection` |
| `req.getConnectionORM(db_name?\|credentials?)` | function | *(Requires `bindDatabase: true`)* Loads Sequelize models into an **isolated** object (`orm.<ModelName>`, plus `sequelize`, `Op`, `QueryTypes`, `connection`). Ad-hoc credentials require a `models` folder strictly inside `src/models/datasource/` |
| `req.closeConnection(credentials)` | async function | *(Requires `bindDatabase: true`)* Closes a cached ad-hoc Sequelize pool, cancels its idle-TTL timer, and evicts both `_adhocConn` and matching `_ormCache` entries |
| `req.config` | `object` | Per-request cloned app config from `appConfig` (`databases` key removed) |
| `req.util` | `util class` | *(Requires `bindUtil: true`)* Static utility helpers (`pluralize`, `sha256`, `uuid`, `generate_password`, safe `obj_merge`/`combine`, date helpers, …) |
| `req.getEnv(key)` | function | Request-level metadata (`'host'`, `'remote-addr'`, `'uri'`, `'url'`, `'base-url'`, `'full-url'`, `'https'`, `'protocol'`, or header name). `'remote-addr'` uses `req.ip` only when Express `trust proxy` is enabled |
| `req.writeLog(fname?, message, append?)` | function | Synchronously writes to `src/logs/<fname>.log` (omit `fname` for `debug.log`). Path-traversal and symlink escapes outside `src/logs/` throw `PathSecurityError`. Handles circular objects and `BigInt` safely |
| `req.formatMessage(key, ...values)` | function | Translates a message key using the active language file; supports `?` placeholders |
| `req._lng_messages` | `object` | Raw key → string map for the active language |
| `req.response_logger` | function | Called after every response — override in `appConfig` for custom metadata logging |
| `req.thread_response_logger` | function | Called after every thread/activity response — override in `appConfig` |
| `req.app_lang` | `string` | Resolved, allowlisted active language code (`'en'`, `'hi'`, …) |
| `req.NODE_ENV` | `string` | `process.env.NODE_ENV` |
| `req.begin_timestamp` | `Date` | When the request arrived |
| `req.end_timestamp` | `Date` | When the response was sent |

> **Removed in v3.0.0 — never use:** `req.db`, `req.dbConnection()`, `global.formatMessage`, `util.md5()`, and `util.SHA1()`.

---

## Standard Response Format

When `autoFormatResponse: true`, non-empty `res.json()` / string `res.send()` responses are wrapped into:

```json
{
  "error": false,
  "code": 200,
  "message": "",
  "timestamp": 1712345678000,
  "data": {}
}
```

### Rules
- Set `error: true` when reporting a failure.
- Set `code` to an HTTP status code (`100`–`599`); HTTP status is set to match.
- Put result payload in `data` (scalar/null `data` values are preserved safely).
- `message` can be a plain string or an i18n key (auto-translated when `lang` is enabled).
- Extra top-level keys not in `{ error, code, message, data, timestamp, forceLogin }` are merged into `data`.
- Set `forceLogin: true` with `error: true` to return `code: 403` and include `"forceLogin": true`.
- Empty / `204` / `304` responses are not wrapped.

```js
res.json({ data: { users } });
res.json({ message: 'USERS_FETCHED', data: { users } });
res.json({ error: true, code: 400, message: 'INVALID_INPUT' });
res.json({ error: true, forceLogin: true, message: 'SESSION_EXPIRED' });
```

---

## Writing Routes

```js
'use strict';

const express = require('express');
const router = express.Router();

router.post('/login', async (req, res, next) => {
    try {
        const { email, password } = req.data;
        const orm = req.getConnectionORM('default');
        const user = await orm.User.findOne({ where: { email } });
        if (!user) return res.json({ error: true, code: 404, message: 'USER_NOT_FOUND' });
        res.json({ data: { token: '...' } });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
```

### Key Route Rules
- Use `req.data` for merged input (remember body overrides query). For strict source separation, read `req.body` or `req.query` explicitly.
- Pass unexpected errors to `next(err)`. `errorHandler` honors `err.statusCode` (400–599), masks internal/DB/path/loader/FS errors in production regardless of `responseErrorCode`, translates matching i18n keys, and validates `res.redirectUrl` against open redirects in all environments.
- Rejected `async` handlers are forwarded to `errorHandler` on both Express 4 and 5, though explicit `try/catch + next(err)` remains recommended.

---

## Database — Raw SQL & Streaming via `MySqlUtil`

Requires `bindDatabase: true` in `appConfig.js` (or standalone `require('@krvinay/express_api/mysql')`). `multipleStatements` defaults to `false`, passing an unknown explicit `db_name` throws `ConfigError`, `logQueryParameters` is opt-in (default `false`), and `MySqlUtil._createQuery` no longer prepends `SELECT 1;` while returning identical shapes (`QueryTypes.RAW`). Scalar `?` placeholders stringify plain objects by default; only `SET ?` expands plain objects — never pass raw user objects into `SET ?` without allowlisting keys.

```js
const conn = req.getConnection();             // default DB
const conn = req.getConnection('analytics');  // named DB from src/config/database.js

// Ad-hoc independent tenant MySQL host (uncapped Map cache, default pool min:0 / max:10,
// idle-TTL eviction after req.config.adhocIdleTtlMs [default 10 min], safe close)
const conn = req.getConnection({ host, username, password, database });

// SELECT -> Row[]
const rows = await conn.querySync('SELECT * FROM users WHERE id = ?', [userId]);

// INSERT -> ResultSetHeader (insertId, affectedRows, etc.)
const result = await conn.querySync('INSERT INTO users SET ?', [{ name, email }]);

// UPDATE / DELETE -> ResultSetHeader
await conn.querySync('UPDATE users SET active = ? WHERE id = ?', [1, userId]);

// Streaming (objectMode Readable — works over encrypted proxy and direct MySQL)
for await (const row of conn.queryStream('SELECT * FROM large_table')) {
    // process row incrementally with backpressure
}

// Transactions (pinned cleanly to a single session over database-proxy too)
const tx = await conn.beginTransactionSync('READ COMMITTED');
try {
    await tx.querySync('INSERT INTO orders SET ?', [orderData]);
    await tx.querySync('UPDATE inventory SET qty = qty - 1 WHERE id = ?', [itemId]);
    await tx.commitSync();
} catch (err) {
    await tx.rollbackSync();
    throw err;
}

// Legacy callback style
conn.query('SELECT * FROM users', (err, rows) => { ... });
```

Escaping helpers: `conn.escape(value)`, `conn.escapeId(identifier)`, `conn.format(sql, values)`, `conn.raw(sql)`.

---

## Database — Sequelize ORM via `req.getConnectionORM()`

Model files live in `src/models/datasource/<db_name>/`. Each exports `(sequelize, DataTypes) => Model`.

```js
const orm = req.getConnectionORM('default');
const tenantOrm = req.getConnectionORM({ host, username, password, database, models: 'default' });
const user = await orm.User.findOne({ where: { id: req.data.id } });
const rawSequelize = orm.connection;
```

- Always use `req.getConnectionORM()` — results are isolated and cached per target.
- Ad-hoc `models` folder names are strictly contained inside `src/models/datasource/`.
- Call `await req.closeConnection(credentials)` when retiring temporary ad-hoc tenant pools (cancels idle timer and evicts both `_adhocConn` and matching `_ormCache` entries).

---

## `appConfig.js`

```js
module.exports = (req) => {
    req.config = {
        // --- Opt-in bindings (both default to FALSE in v3.0.0) ---
        bindUtil: false,                // set true to attach req.util
        bindDatabase: false,            // set true to attach req.getConnection / getConnectionORM / closeConnection

        // --- Ad-hoc connection idle-TTL (ms; 0 disables) ---
        adhocIdleTtlMs: 10 * 60 * 1000,

        // --- Behaviour flags ---
        autoFormatResponse: true,
        responseErrorCode: 422,

        // --- Security headers & CORS (explicit allowlist; never '*' in production) ---
        enable_security_header: true,
        allowedOrigins: [],             // e.g. ['https://app.example.com', 'https://*.example.com']
        allowedMethods: 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        allowedHeaders: [],
        // forceHsts: false,            // HSTS is emitted automatically when req.secure is true

        // --- Database error masking (covers Sequelize, raw mysql2, and proxy errors) ---
        db_error_message: 'MYSQL_ERROR',

        // --- Console suppression ---
        disableConsoleLog: false,
        disableConsoleInfo: false,

        // --- i18n (strict locale allowlist; unrecognized headers fall back to lang_default) ---
        lang: true,
        lang_var: (req) => req.getEnv('app_lng') || 'en',
        lang_default: 'en',

        // --- Custom headers & public route list ---
        headers: { Server: 'Unknown' },
        whitelist_urls: new Set(['user/login']),
    };

    // Log metadata only — never dump raw req.data, res_data, tokens, or passwords
    req.response_logger = (req, err, res) => {
        const execution_duration = req.end_timestamp.getTime() - req.begin_timestamp.getTime();
        const log = {
            url: req.getEnv('url'),
            method: req.method,
            execution_duration,
            remote_addr: req.getEnv('remote-addr'),
            status: res && typeof res === 'object' ? res.code : undefined,
            error_code: err ? (err.code || err.name) : undefined,
        };
        console.log('req_res', log);

        const isDbError = Boolean(
            err && (
                err.isDatabaseError ||
                (typeof err.name === 'string' && err.name.includes('Sequelize')) ||
                err.sqlState ||
                typeof err.errno === 'number'
            )
        );
        if (isDbError) {
            req.writeLog('mysql_errors', {
                ...log,
                name: err.name,
                code: err.code,
                errno: err.errno,
                sqlState: err.sqlState,
                message: err.message,
                stack: err.stack,
            });
        } else if (err) {
            req.writeLog('errors', { ...log, name: err.name, message: err.message, stack: err.stack });
        }
    };

    req.thread_response_logger = req.response_logger;
};
```

---

## `database.js` (Direct MySQL & Encrypted `database-proxy`)

```js
module.exports = {
    default: {
        host: process.env.DB_HOST,
        username: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        connectTimeout: 60 * 1000,
        pool: { min: 2, max: 20, idle: 30000, acquire: 30000, evict: 1000 },
        // multipleStatements: false, // default in v3.0.0; set true only where required
        logging: (_sql, ms) => {
            if (process.env.NODE_ENV !== 'production') console.log('sql_ms', ms);
        },
    },
    db_slug: {
        // Proxy mode: http(s):// domain root + DB slug, and two-part "<tokenId>.<secret>" credential
        // Uses dynamic HMAC-SHA256 auth, binary AES-256-GCM encryption, and NDJSON streaming
        host: process.env.PROXY_DB_URL,     // e.g. 'https://proxy.example.com/db_slug'
        token: process.env.PROXY_DB_TOKEN,  // '<tokenId>.<secret>' (or () => '<tokenId>.<secret>')
        connectTimeout: 10 * 1000,
        queryTimeout: 30 * 1000,
        keepAlive: true,
    },
};
```

- `token` must never be empty and must follow `<tokenId>.<secret>` (the secret never crosses the wire; secrets shorter than 32 chars emit a `SecurityWarning`).
- Proxy connections never expose `token` on `connection.config.user` (redacted to `'proxy'`), and proxy `host` URLs must not contain credentials, query parameters, or fragments.

---

## i18n — Language Files

```js
// src/lang/en.js
module.exports = {
    USER_NOT_FOUND: 'User not found.',
    INVALID_INPUT: 'Invalid input provided.',
    WELCOME: 'Welcome, ?!',
};
```

Always use `req.formatMessage('WELCOME', userName)` — `global.formatMessage` was removed in `v3.0.0`. Unrecognized or malformed locale headers automatically fall back to `lang_default` and never escape `src/lang/`.

---

## Helpers & Utilities

Extend `@krvinay/express_api/util` in `src/helpers/index.js`. Note:
- `util.sha256(str)` replaces the removed `util.md5()` and `util.SHA1()`.
- `util.obj_merge()` and `util.combine()` reject `__proto__`, `constructor`, and `prototype` keys.
- `util.generate_password(len, type?)` uses `crypto.randomInt()` with uniform sampling and supports any non-negative integer length.
- `util.mt_rand(min, max)` and `util.uuid()` use Node's `crypto` module.
- Other helpers: `pluralize`, `singularize`, `underscore`, `humanize`, `camelize`, `format`, `sortByKey`, `mapTree`, `get_ipv4_addr`, date helpers.

---

## Activities (Background Threads)

```js
// src/activities/index.js
module.exports = {
    async main(req, payload) {
        return { ok: true, ...payload };
    },
};
```

Invoke via `@krvinay/express_api/threads`:

```js
const threads = require('@krvinay/express_api/threads');

// Strip authorization and cookie headers unless the worker explicitly requires them
const safeHeaders = { ...req.headers };
delete safeHeaders.authorization;
delete safeHeaders.cookie;

threads('index', 'main', { userId: req.data.userId }, safeHeaders, (err, result) => {
    if (err) return req.writeLog('thread_errors', err.message);
    req.writeLog('threads', result);
}, 5000);
```

- `activity` is strictly contained within `src/activities/`; `execFunction` must be an own function property (`Object.hasOwn`).
- Concurrency is **uncapped** unless `EXPRESS_API_MAX_THREADS` is set to a positive integer; when exceeded, `callback` receives a user-friendly `503` error (`code: 'THREAD_LIMIT_REACHED'`).
- Timed-out workers receive `SIGTERM` followed by `SIGKILL` escalation after 2 seconds.
- `req.get(header)` inside activities is case-insensitive.

---

## Logging & Environment Variables

```js
req.writeLog('Something happened');                  // src/logs/debug.log
req.writeLog('payments', { txId, amount });          // src/logs/payments.log
req.writeLog('payments/refunds', refundData);        // src/logs/payments/refunds.log
req.writeLog('report', reportData, false);           // overwrite (still contained in src/logs/)
```

Key env vars: `NODE_ENV`, `PORT`, `SRC`, `APP_ROOT` (explicit project root override), `EXPRESS_API_MAX_THREADS` (optional worker cap), `DB_*`, `PROXY_DB_URL`, `PROXY_DB_TOKEN`.

---

## What NOT to Do

- Do NOT use removed v2 APIs: `req.db`, `req.dbConnection()`, `global.formatMessage`, `util.md5()`, or `util.SHA1()`.
- Do NOT assume `bindDatabase` or `bindUtil` are enabled — both default to `false` in `v3.0.0`.
- Do NOT pass untrusted paths into `req.writeLog()`, `activity`, `models`, or `lang` headers (they are rejected by `resolveContainedPath`).
- Do NOT enable `allowedOrigins: ['*']` in production, log raw `req.data` / `res_data` / SQL / tokens, or forward `authorization` / `cookie` headers blindly to background workers.
- Do NOT enable `multipleStatements: true` unless a specific DB genuinely requires stacked statements.
- Do NOT leave large body limits like `50mb` in `server.js` unless an endpoint specifically needs them (`1mb` is the default template limit).
- Do NOT pass raw DB credentials in `appConfig.js` — keep them in `database.js` sourced from `.env` / secret management.
- Do NOT return raw error stacks or filesystem paths to clients in production — pass errors to `next(err)`.
