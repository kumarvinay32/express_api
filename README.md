# Express API Microservice

A security-hardened Node.js API microservice framework built on Express, MySQL2, and Sequelize — engineered for **encrypted proxy database connections** (no more VPNs or exposed MySQL ports for developers: each request dynamically generates a short-lived, single-use HMAC-SHA256 token while the shared secret is never transmitted over the network, paired with binary AES-256-GCM payload encryption, NDJSON row streaming, and pinned transactions) alongside direct and multi-tenant MySQL pools. Ships with robust, production-ready security defaults (strict path containment, fail-closed auth scaffolding, SQL and prototype-pollution guards, hardened CORS/headers, error masking, and redacted logging) for rapidly building APIs in JavaScript or TypeScript.

Includes **`conn.queryStream()`** for processing huge datasets incrementally in chunks with backpressure and constant memory usage — directly from MySQL or seamlessly over the encrypted proxy.

## 🆕 What's new in v3.0.0

- **Removed deprecated APIs:** `req.db`, `req.dbConnection()`, `global.formatMessage`, `util.md5()`, and `util.SHA1()` are removed — see [Migrating to v3](#-migrating-to-v3)
- **Opt-in bindings by default:** `bindDatabase` and `bindUtil` now default to `false` in both runtime config and newly scaffolded `appConfig` templates (explicitly set `true` when needed)
- **Dynamic encrypted proxy transport & streaming:** proxy connections use a two-part `<tokenId>.<secret>` credential with per-request `HMAC-SHA256` dynamic auth, `HKDF-SHA256` derived keys, binary `AES-256-GCM` request/response encryption, framed NDJSON row streaming, keep-alive pooling, request timeouts, `X-Proxy-Client: express_api/3.0.0`, and full Sequelize / `MySqlUtil` transaction pinning
- **`conn.queryStream(sql, ...params)`** — public `objectMode` Node `Readable` stream on both proxy (encrypted NDJSON with backpressure) and direct MySQL connections
- **No `SELECT 1;` insert hack & safer SQL default:** `MySqlUtil._createQuery` no longer prepends `SELECT 1;` (preserving the exact `querySync()` return format via `QueryTypes.RAW`), and `multipleStatements` now defaults to `false`
- **Hardened ad-hoc multi-tenant caching:** uncapped `Map`-backed caching for independent tenant MySQL hosts, ad-hoc pool defaults `{ min: 0, max: 10, idle: 30000, acquire: 30000, evict: 1000 }`, configurable `adhocIdleTtlMs` (default 10 min) idle-TTL eviction, and safe close that defers closing while connections are borrowed; `closeConnection()` now also evicts matching `req._ormCache` entries
- **Security hardening across the framework:** strict path-containment checks in `languageHandler`, `req.writeLog()` (sync, CRLF-escaped strings), thread `activity` loading, `SRC` validation, and `getConnectionORM({ models })`; `SqlString` scalar `?` object-expansion protection (only `SET ?` expands plain objects) and `Object.hasOwn()` guards; `ConfigError` on unknown explicit `db_name`; opt-in `logQueryParameters`; fail-closed JS/TS `helpers/authenticate` scaffold (`database.js` reads credentials from `process.env`); prototype-pollution guards in `util`; CORS wildcard scheme/port/public-suffix validation (incl. PaaS suffixes); HTTPS-only HSTS; validated trace headers; `trust proxy`-aware `remote-addr`; `req.data` body-over-query precedence; production error masking regardless of `responseErrorCode: 422`; open-redirect guards enforced in all environments; query-stripped 404 messages; proxy buffering/line-length bounds, wall-clock deadlines, and weak-secret warnings; `execFileSync` in the scaffolder; hardened JS/TS templates (`allowedOrigins: []`, redacted loggers, `1mb` body limits, auth/cookie headers stripped in helper thread calls)
- **Utilities & threads:** added `util.sha256()`, removed length limit in `util.generate_password()` (uniform `crypto.randomInt()` sampling), optional `EXPRESS_API_MAX_THREADS` (uncapped unless set; HTTP `503` user-friendly message when reached), `SIGKILL` escalation on timeout, `APP_ROOT` root-directory override, and a built-in `node --test` suite
- **Updated peer dependencies:** `@types/express@>=4.17.0`, `dotenv@>=17.2.0`, `express@>=4.21.0`, `mysql2@>=2.3.3`, `sequelize@>=6.0.0`

<details>
<summary>What's new in v2.2.0</summary>

- **`closeConnection()` for ad-hoc connections** — asynchronously close and evict cached ad-hoc database connection pools by passing the credentials object, available via `req.closeConnection()` and the standalone `mysql.closeConnection()` export
- **Clean installations** — removed the `postinstall` script from `package.json` for completely silent, script-free installs during `npm install` and CI/CD runs

</details>

<details>
<summary>What's new in v2.1.0</summary>

- **Breaking: `mysql.db` and `mysql.dbConnection` removed from the standalone `@krvinay/express_api/mysql` export** — use `mysql.getConnectionORM('default')` instead
- **`req.getConnectionORM()`** — loads Sequelize models into an isolated object (`orm.<ModelName>`) instead of the shared `req.db`
- **Ad-hoc database credentials** — `getConnection()` accepts a credentials object with automatic per-credential caching
- **`disableSequelizeORM` config flag** — opted out of `req.db` (obsoleted by `req.db` removal in v3.0.0)
- **Deprecated: `req.db` and `req.dbConnection()`** — removed in v3.0.0
- Synchronous model loading, response scalar wrapping, `util` regex/charset fixes, optional thread callbacks, URL-encoded error redirects, and cross-platform nested `writeLog` paths

</details>

<details>
<summary>What's new in v2.0.0</summary>

- **First-class TypeScript support** — `.js`, `.cjs`, `.ts`, and `.cts` supported interchangeably
- **`npx express-api init`** — interactive scaffolding CLI that records dependencies at your chosen versions and installs them
- **Express 4 and 5 compatible** — `express@^4.21.2 || ^5.0.0` with async error bridging
- **Breaking:** deprecated `util`, `threads`, and `mysql` properties removed from the main export — use subpath imports

</details>

## 🚚 Migrating to v3

| Area | v2.x | v3.0.0 |
|------|------|--------|
| Models / `Op` / `QueryTypes` | `req.db.User`, `req.db.Op`, `req.db.QueryTypes` | `const orm = req.getConnectionORM('default'); orm.User`, `orm.Op`, `orm.QueryTypes` |
| Raw Sequelize instance | `req.dbConnection('default')` / `req.db.getConnection()` | `req.getConnection('default').connection` |
| App config bindings | `bindDatabase` & `bindUtil` defaulted to `true` | Default to `false` — explicitly set `bindDatabase: true` / `bindUtil: true` in `appConfig` |
| Language formatting | `global.formatMessage('KEY')` | `req.formatMessage('KEY')` |
| Hashing utilities | `util.md5()` / `util.SHA1()` | `util.sha256()` (or Node `crypto`) |
| Request payload precedence | `req.data` (`query` overwrote `body`) | `req.data` (`body` wins over `query`) |
| Direct MySQL `multipleStatements` | Enabled by default | Disabled by default — set `multipleStatements: true` in `src/config/database.js` / `database.ts` (and on the proxy slug if using `database-proxy`) only for connections running stacked multi-statement queries |
| Proxy configuration | `token: "<static-token>"` | `host: "https://proxy.example.com/<slug>"`, `token: "<tokenId>.<secret>"` (dynamic HMAC + `AES-256-GCM` streaming) |
| Ad-hoc pool defaults | `{ min: 2, max: 20, ... }` | `{ min: 0, max: 10, idle: 30000, acquire: 30000, evict: 1000 }` + `adhocIdleTtlMs` idle-TTL eviction |
| CORS wildcards | Scheme-agnostic | Exact scheme + port match; blocks common multi-part public suffixes (`*.co.uk`, etc.) |

```js
// ❌ v2 (removed in v3.0.0)
const user = await req.db.User.findOne({ where: { id } });
const raw = req.dbConnection('default');
const msg = global.formatMessage('WELCOME', name);
const digest = req.util.md5(input);

// ✅ v3.0.0 (with bindDatabase: true, bindUtil: true in appConfig)
const orm = req.getConnectionORM('default');
const user = await orm.User.findOne({ where: { id } });
const raw = req.getConnection('default').connection;
const msg = req.formatMessage('WELCOME', name);
const digest = req.util.sha256(input);
```

> [!IMPORTANT]
> **Multi-statement queries (`multipleStatements`):** In `v3.0.0`, `multipleStatements` defaults to `false`. If your project executes stacked queries (multiple SQL statements separated by `;` in a single `querySync()` / `query()` call), explicitly enable it **only on the specific connection** that requires it in `src/config/database.js` or `src/config/database.ts`:
>
> ```js
> // src/config/database.js (or .ts)
> default: {
>     host: process.env.DB_HOST,
>     username: process.env.DB_USER,
>     password: process.env.DB_PASSWORD,
>     database: process.env.DB_NAME,
>     multipleStatements: true, // required only if this DB runs stacked multi-queries
> }
> ```
>
> If those queries go through `database-proxy`, also set `"multipleStatements": true` on that database slug in the proxy server's `databases.json`.

<details>
<summary>Older migration guides (v1 → v2 → v2.1)</summary>

### Migrating to v2

```js
// ❌ v1 (removed)
const api = require("@krvinay/express_api");
api.util.pluralize('user');
api.threads('index', 'main', payload, headers, callback);
api.mysql.getConnection();

// ✅ v2+
const util = require("@krvinay/express_api/util");
const threads = require("@krvinay/express_api/threads");
const mysql = require("@krvinay/express_api/mysql");
```

### Migrating to v2.1

```js
// ❌ v2.0 (removed, standalone mysql export only)
const models = mysql.db;
models.connection = models.getConnection();
module.exports = models;

// ✅ v2.1+
module.exports = mysql.getConnectionORM('default');
```

</details>

## ✨ Features

- **🚀 Guided Setup** - `npx express-api init` scaffolds a complete project structure
- **📊 Auto Response Formatting** - Consistent API response structure out of the box (with `req.data = { ...req.query, ...req.body }` body-over-query precedence)
- **🗄️ Flexible Database Support** - Powered by MySQL2 and Sequelize with connection pooling, raw SQL callback/async wrappers (`MySqlUtil`), streaming (`queryStream()`), and encrypted streaming proxy support (`database-proxy`)
- **🛠️ Configurable Error Messages** - `db_error_message` masks Sequelize, raw `mysql2`, and proxy database errors consistently
- **🌍 Multilingual Support** - Built-in, traversal-safe internationalization via `req.formatMessage()`
- **📝 Response Logger Hook** - Configurable logging for all API responses (redacted by default in templates)
- **⚡ Thread Support** - Execute activities asynchronously in forked child processes with optional `timeout` (ms), `SIGKILL` escalation, path-containment checks, and optional `EXPRESS_API_MAX_THREADS` concurrency limit
- **📚 Helper Function Library** - Pre-built utilities (`pluralize`, `sha256`, `uuid`, `generate_password`, safe `obj_merge`/`combine`, date helpers, …)
- **📄 File Logging** - Traversal-safe synchronous file logging inside `src/logs/` via `req.writeLog()`
- **🔐 Response Header Management** - Built-in strict CORS and security headers (HTTPS-only HSTS, validated `X-Request-ID` / `X-Correlation-ID`)
- **🟦 First-class TypeScript Support** - `.js`, `.cjs`, `.ts`, and `.cts` sources loaded interchangeably with full typings
- **🤖 AI Agent Ready** - Ships with `AGENT.md` describing the framework's v3.0.0 patterns, conventions, and security rules

## 📦 Installation

### Project dependencies — installed by `init`, not by npm

Installing `@krvinay/express_api` pulls in **only the framework itself — zero dependencies**. `express`, `sequelize`, `mysql2`, and `dotenv` are declared as *optional peers*, so npm does **not** pre-install them — instead, `npx express-api init` asks which Express version you want and then installs everything at your chosen versions:

- `express` — `4`, `5`, or an exact version (accepts `express@>=4.21.0`; Express 4 & 5 are supported and rejected `async` route handlers reach the error handler on either)
- `sequelize`, `mysql2`, `dotenv` — kept if already installed/declared, otherwise the latest release
- TypeScript projects additionally get `typescript`, `ts-node`, `@types/node`, and `@types/express` (matching your Express major) as `devDependencies`

### Scaffolding — complete the setup with `init`

```sh
npm install @krvinay/express_api
npx express-api init
```

Flags for non-interactive use:

```sh
npx express-api init --yes          # accept defaults, no questions
npx express-api init --lang=ts      # force TypeScript templates
npx express-api init --src=app      # custom source directory
npx express-api init --express=4    # use Express 4 (also accepts 5 or a specific version like 4.22.3)
```

Notes:
- The Express question is only asked when your `package.json` doesn't declare express yet, and its default is whatever is already installed — nothing gets upgraded implicitly.
- Only missing files are ever created — existing files are never overwritten, and re-running `init` is always safe.
- Flags, `--yes`, or a non-interactive shell skip the prompts and use defaults / env vars.

| Variable   | Description                  | Default | Options        |
|------------|------------------------------|---------|----------------|
| `SRC`      | Application source directory | `src`   | Any valid relative path |
| `SRC_LANG` | Language of scaffolded files | auto    | `js` / `ts` (auto-detects `ts` when a `tsconfig.json` exists) |

```sh
# Linux / macOS
SRC=src SRC_LANG=ts npx express-api init --yes

# Windows (CMD / PowerShell)
npx cross-env SRC=src SRC_LANG=ts npx express-api init --yes
```

## 🚀 Getting Started

```sh
mkdir my-api-project && cd my-api-project
npm init -y
npm install @krvinay/express_api
npx express-api init
npm start
```

> [!TIP]
> Set `SRC="/"` to skip source directory creation. The package will treat your root directory as the source directory.

## 📁 Project Structure

```
project-root/
├── src/                          # Source directory (configurable via SRC)
│   ├── activities/               # Thread-related files and functions
│   │   └── index.js              # Sample thread function
│   ├── config/                   # Configuration files
│   │   ├── appConfig.js          # Main configuration file
│   │   └── database.js           # Database connection config
│   ├── helpers/                  # Utility function library
│   │   └── index.js              # Helper functions
│   ├── lang/                     # Internationalization files
│   │   ├── en.js                 # English translations
│   │   └── hi.js                 # Hindi translations
│   ├── logs/                     # Log files directory
│   ├── models/                   # Database models
│   │   ├── datasource/           # Sequelize table schemas
│   │   └── index.js              # Database connection (MySQL/Sequelize)
│   └── routes/                   # API route definitions
│       └── index.js              # Main route file
├── .env                          # Environment variables
├── .gitignore                    # Git ignore rules
├── README.md                     # Project documentation
├── tsconfig.json                 # (TypeScript projects only)
└── server.js                     # Application entry point
```

In TypeScript projects all source files are scaffolded as `.ts`. The framework loads `.js`, `.cjs`, `.ts`, and `.cts` files interchangeably.

## ⚙️ Configuration

### Existing Projects (`server.js`)

```javascript
require("dotenv").config({ quiet: true });
const server = require('express')();
const { json, urlencoded } = require('express');
const default_port = 8080;

server.use(json({ limit: '1mb' }));
server.use(urlencoded({ limit: '1mb', extended: true }));
server.use(require("@krvinay/express_api"));

server.listen(process.env.PORT || default_port, () => {
    console.log("Server running on port " + (process.env.PORT || default_port));
});
```

### Opt-in bindings in `appConfig.js`

In `v3.0.0`, both `bindDatabase` and `bindUtil` default to `false` (including in scaffolded templates). Enable only what your service uses:

```javascript
req.config = {
    bindUtil: true,                // attach req.util
    bindDatabase: true,            // attach req.getConnection, req.getConnectionORM, req.closeConnection
    adhocIdleTtlMs: 10 * 60 * 1000 // idle-TTL before ad-hoc pools close safely (0 disables)
};
```

## 🟦 TypeScript Support

```sh
mkdir my-api-project && cd my-api-project
npm init -y
npm install @krvinay/express_api
npx express-api init --lang=ts
npm start
```

Every application file may be `.js`, `.cjs`, `.ts`, or `.cts`. Both `module.exports = …` and `export default …` are supported. When running plain `node server.js`, the framework transparently registers `ts-node`, `tsx`, or `@swc-node/register` (whichever is installed) in transpile-only mode, including inside forked thread workers.

```ts
import { Router, Request, Response, NextFunction } from 'express';

const routes = Router();

routes.get('/users', async (req: Request, res: Response, next: NextFunction) => {
    try {
        const conn = req.getConnection();
        const users = await conn.querySync('SELECT * FROM users WHERE id = ?', req.data.id);
        res.json({ data: { users } });
    } catch (err) {
        next(err);
    }
});

export default routes;
```

## 🔧 Environment Configuration

```env
# Node Application environment
NODE_ENV=dev

# Server Configuration
PORT=8080

# Source Directory (default: src)
SRC=src

# Optional explicit project root override (useful in monorepos / linked installs)
# APP_ROOT=/path/to/project

# Optional cap on concurrent forked thread workers (uncapped when unset)
# EXPRESS_API_MAX_THREADS=8

# Database Configuration
DB_HOST=localhost
DB_USER=root
DB_PASSWORD=
DB_NAME=your_database

# Optional Proxy Database Configuration (two-part "<tokenId>.<secret>")
# PROXY_DB_URL=https://proxy.example.com/hrms
# PROXY_DB_TOKEN=svc_abc123.your-secret-here
```

## 📖 Usage

### Package exports

| Import | Provides |
|--------|----------|
| `@krvinay/express_api` | The framework middleware to mount with `server.use(...)` |
| `@krvinay/express_api/util` | Static utility helpers (`pluralize`, `sha256`, `uuid`, `generate_password`, safe `obj_merge`/`combine`, date helpers, …) |
| `@krvinay/express_api/threads` | `threads(activity, execFunction, payload, headers, callback, timeout?)` — run an activity in a child process |
| `@krvinay/express_api/mysql` | Standalone database access (`getConnection()`, `getConnectionORM()`, `closeConnection()`) outside a request context |

```js
// JavaScript
const util = require("@krvinay/express_api/util");
const threads = require("@krvinay/express_api/threads");
const mysql = require("@krvinay/express_api/mysql");
```

```ts
// TypeScript
import util from "@krvinay/express_api/util";
import threads from "@krvinay/express_api/threads";
import mysql from "@krvinay/express_api/mysql";
```

### 🗄️ Database access

When `bindDatabase: true` is set in `appConfig.js` (or using the standalone `@krvinay/express_api/mysql` export), every database in `src/config/database.js` is configured with `multipleStatements: false` by default and without the legacy `SELECT 1;` insert hack (`QueryTypes.RAW` preserves the exact `querySync()` return format for `SELECT`, `INSERT`, `UPDATE`, `DELETE`, and multi-statement queries).

#### Raw SQL & Streaming (`getConnection`)

`req.getConnection(db_name?)` returns a `MySqlUtil` wrapper for raw SQL. It accepts either a configured `db_name` or an ad-hoc credentials object:

```js
const conn = req.getConnection();                                            // default db
const conn = req.getConnection('analytics');                                 // named db from database.js
const conn = req.getConnection({ host, username, password, database });      // ad-hoc independent MySQL host
const rawSequelize = conn.connection;                                        // raw Sequelize instance

// Promise API (returns Row[] or ResultSetHeader)
const rows = await conn.querySync('SELECT * FROM users WHERE id = ?', req.data.id);

// Streaming API (objectMode Node Readable — works over proxy & direct MySQL)
for await (const row of conn.queryStream('SELECT * FROM large_table')) {
    // process row incrementally
}
```

#### Connecting via `database-proxy` (encrypted streaming)

Pass an `http(s)://` proxy base URL (including the DB slug at the domain root) as `host` and a two-part `"<tokenId>.<secret>"` credential as `token` (or a function returning it for dynamic rotation):

```js
// src/config/database.js
module.exports = {
    hrms: {
        host: process.env.PROXY_DB_URL,     // e.g. "https://proxy.example.com/hrms"
        token: process.env.PROXY_DB_TOKEN,  // "<tokenId>.<secret>" (secret never crosses the wire)
        connectTimeout: 10000,
        queryTimeout: 30000,
        keepAlive: true
    }
};
```

Every proxy request sends a fresh dynamic `Authorization: Bearer v1.<tokenId>.<unixTs>.<nonce>.<sig>` token (HMAC-SHA256 bound to method, path/slug, timestamp, nonce, and body hash), encrypts SQL and results with per-request `HKDF-SHA256` + binary `AES-256-GCM` frames (`frameSeq`/`isFinal` AAD anti-reorder/truncation), streams rows as NDJSON, and pins Sequelize / `MySqlUtil` transactions (`SET TRANSACTION ISOLATION LEVEL`, `START TRANSACTION`/`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`/`ROLLBACK TO`) to a single proxy session.

See [MySqlProxyServer.md](./MySqlProxyServer.md) for the complete guide to building a compatible MySQL proxy server (token creation/storage, authentication & encryption, and `mysql2/promise` endpoints).

#### Isolated Sequelize ORM (`getConnectionORM`)

`req.getConnectionORM(db_name?)` loads Sequelize models into an isolated object (`orm.<ModelName>`). Pass a configured `db_name`, or ad-hoc credentials with a required `models` folder name (contained strictly inside `src/models/datasource/`):

```js
const orm = req.getConnectionORM('default');
const tenantOrm = req.getConnectionORM({ host, username, password, database, models: 'default' });
const user = await orm.User.findOne({ where: { id: req.data.id } });
```

#### Ad-hoc connection caching & cleanup (`closeConnection`)

Ad-hoc connections (for independently hosted tenant MySQL instances) are stored in an uncapped `Map` cache with default pool `{ min: 0, max: 10, idle: 30000, acquire: 30000, evict: 1000 }`:
- **Idle-TTL eviction:** entries inactive for `req.config.adhocIdleTtlMs` (default `10 * 60 * 1000` ms; set `0` to disable) are evicted and closed safely.
- **Safe close:** if the pool still reports borrowed in-flight connections when the idle timer fires, closing is deferred (`30s` retry) instead of killing active queries.
- **Manual cleanup:** `await req.closeConnection(credentials)` (or `await mysql.closeConnection(credentials)`) cancels the timer, closes the pool, and evicts both `_adhocConn` and matching `_ormCache` entries immediately:

```js
const credentials = { host, username, password, database };
const conn = req.getConnection(credentials);
// ... run queries ...
await req.closeConnection(credentials);
```

> [!NOTE]
> The standalone `@krvinay/express_api/mysql` export exposes `getConnection()`, `getConnectionORM()`, and `closeConnection()` — and nothing else.

### ⚡ Threads

`threads(activity, execFunction, payload, headers, callback, timeout?)` runs `src/activities/<activity>.js` in a forked child process with strict path containment and `Object.hasOwn()` method verification:
- Concurrency is **uncapped** unless `EXPRESS_API_MAX_THREADS` is set to a positive integer.
- When that limit is reached, `callback` receives a user-friendly error (`'The server is currently busy handling other requests. Please try again in a moment.'`) with `code: 'THREAD_LIMIT_REACHED'` and `statusCode: 503`.
- Timed-out workers receive `SIGTERM` followed by `SIGKILL` escalation after 2 seconds.

## 🤖 AI Agent Guide

Every project scaffolded by this package includes `AGENT.md` at its root — a complete guide covering the framework's v3.0.0 APIs, security rules, and conventions for AI coding agents. Point your coding agent to `AGENT.md` (or copy it into your agent's project-instructions file) so it follows all conventions automatically.

## 👤 Author

**Vinay Kumar**
- Package: [@krvinay/express_api](https://www.npmjs.com/package/@krvinay/express_api)

## 🆘 Support

For issues and questions, please visit the [GitHub repository](https://github.com/kumarvinay32/express_api) or open an issue.
