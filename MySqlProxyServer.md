# Building a MySQL Proxy Server

This developer guide walks you through building a MySQL HTTP proxy server compatible with `@krvinay/express_api` **v3.0.0**. It covers the three core parts you need to implement: **Token Creation & Storage**, **Authentication & Payload Encryption**, and **`mysql2/promise` Setup & HTTP Endpoints**.

> Mount the proxy at the **domain root**. The client appends the database slug directly before `/execute-sql` or `/transaction/*` (for example, `host: "https://proxy.example.com/db-slug"` calls `POST /db-slug/execute-sql`).

---

## 1. Token Creation & Storage

### Credential Format

Every client credential is a two-part string separated by the first `.`:

```text
<tokenId>.<secret>
```

- `tokenId`: matches `/^[A-Za-z0-9_-]{1,64}$/` (used for `O(1)` database lookup and audit logs; not secret).
- `secret`: high-entropy random string (minimum 32 bytes / 64 hex chars; **never** transmitted over the wire in v3.0.0).

Generate a token with Node's built-in `crypto`:

```js
const crypto = require("crypto");

function generateToken() {
  const id = "svc_" + crypto.randomBytes(6).toString("hex");
  const secret = crypto.randomBytes(32).toString("hex");
  const token = `${id}.${secret}`;
  const sha256 = crypto.createHash("sha256").update(token, "utf8").digest("hex");
  return { id, secret, token, sha256 };
}
```

- Give `token` (`<id>.<secret>`) to the client app (`database.js`).
- Store `id`, `secret`, `allowed_databases`, `enabled`, and `expires_at` using either **Option A: Database Storage (recommended)** or **Option B: Static File Storage** (`sha256` is only needed if you temporarily allow legacy `v2.2.0` static Bearer tokens).

### Option A: Database Storage (Recommended)

Use one dedicated, read-only MySQL pool (`GRANT SELECT` on this table only). Storing tokens in a database supports centralized multi-instance lookups, expiration updates, and immediate revocation without restarting or redeploying the proxy.

```sql
CREATE TABLE IF NOT EXISTS `api_tokens` (
    `id`                VARCHAR(64)  NOT NULL,
    `secret`            VARCHAR(255) NULL COMMENT 'Shared secret for dynamic v1 HMAC-SHA256 + AES-256-GCM',
    `sha256_hash`       CHAR(64)     NULL COMMENT 'Optional SHA-256 hex digest for legacy static Bearer mode',
    `allowed_databases` JSON         NOT NULL COMMENT 'JSON array of DB slugs (e.g. ["db-slug"]) or ["*"]',
    `enabled`           TINYINT(1)   NOT NULL DEFAULT 1,
    `expires_at`        DATETIME(3)  NULL COMMENT 'UTC expiration timestamp; NULL = never expires',
    `updated_at`        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_api_tokens_sha256` (`sha256_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

Lookup query (parameterized; cache hits/misses briefly with TTL, e.g. 30 s positive / 5 s negative, while still checking `expires_at` on **every** request):

```sql
SELECT id, secret, sha256_hash, allowed_databases, enabled, expires_at
FROM `api_tokens`
WHERE id = ?
LIMIT 1;
```

### Option B: Static File Storage

For simple single-instance deployments where you do not want a separate token database, load tokens from a JSON file outside source control (set restrictive permissions such as `chmod 600 tokens.json`) into an `O(1)` `Map` keyed by `id`:

```json
[
  {
    "id": "svc_0123456789ab",
    "secret": "<64-char-hex-secret>",
    "sha256": "<optional-legacy-sha256-hex>",
    "allowedDatabases": ["db-slug"],
    "enabled": true,
    "expiresAt": "2027-12-31T23:59:59.000Z"
  }
]
```

- Set `allowedDatabases: ["*"]` to allow all configured database slugs, or list specific slugs.
- Set `expiresAt: null` only if a token should never expire (not recommended for production).
- Never commit this file to git; mount it via a secrets manager or read-only volume, and reload or restart the proxy when rotating or revoking tokens.
- Keep checking `enabled` and `expiresAt` on **every** request.

### Client Configuration (`src/config/database.js`)

```js
module.exports = {
  "db-slug": {
    host: process.env.PROXY_DB_URL,     // e.g. "https://proxy.example.com/db-slug"
    token: process.env.PROXY_DB_TOKEN,  // "<tokenId>.<secret>" (or () => "<tokenId>.<secret>")
    connectTimeout: 10000,
    queryTimeout: 30000,
    keepAlive: true
  }
};
```

> **Rotation:** Add a new token record (in `api_tokens` or `tokens.json`), update the client's `token`, then disable (`enabled = false`/`0`) or expire the old record for zero-downtime rotation.

---

## 2. Authentication & Payload Encryption

Always run the proxy behind **HTTPS (TLS 1.2+/1.3)**. On top of TLS, `@krvinay/express_api` v3.0.0 authenticates every request with a **dynamic per-request HMAC-SHA256 Bearer token** and encrypts both request and response payloads using binary **AES-256-GCM** (zero extra round trips).

### Protocol Constants

| Constant | Value |
|---|---|
| Request `Content-Type` | `application/vnd.dbproxy.enc+bin` |
| Response `Content-Type` | `application/vnd.dbproxy.enc-stream+bin` |
| HKDF info (request key) | `db-proxy-v1-req` |
| HKDF info (response key) | `db-proxy-v1-res` |
| Request IV (12 bytes) | ASCII `"req"` followed by 9 zero bytes (`req\0\0\0\0\0\0\0\0\0`) |
| Response IV (12 bytes) | ASCII `"res\0"` (4 B) + `uint64 BE` `frameSeq` (8 B) |
| Max frame ciphertext | `16 * 1024 * 1024` bytes (16 MB); recommended slice `64 KB` |

### Dynamic `Authorization` Header

```text
Authorization: Bearer v1.<tokenId>.<unixTs>.<nonceHex>.<sigB64Url>
```

Regex:

```js
/^v1\.([A-Za-z0-9_-]{1,64})\.(\d{1,12})\.([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/
```

- `unixTs`: integer UTC Unix seconds (`Math.floor(Date.now() / 1000)`).
- `nonceHex`: 16 random bytes as 32 lowercase hex chars (`crypto.randomBytes(16).toString("hex")`).
- `sigB64Url`: unpadded `base64url` `HMAC-SHA256(secret, canonical)` over the **exact raw request body bytes**:

```text
canonical = "v1\n" + METHOD.toUpperCase() + "\n" + pathname + "\n" + unixTs + "\n" + nonceHex + "\n" + sha256Hex(rawBody)
```

*(Example `pathname`: `/db-slug/execute-sql` — binds the signature to the exact HTTP method, DB slug, endpoint, timestamp, nonce, and encrypted body.)*

### Verification Steps (Encrypt-then-MAC — Always Authenticate Before Decrypting)

1. Reject missing or malformed `Authorization` headers immediately (`401` + `WWW-Authenticate: Bearer`) **before** buffering body bytes.
2. Check `Content-Type` (`415` otherwise) and enforce body size limit (`413` otherwise).
3. Parse the `v1.*` header and verify `|nowSec - unixTs| <= maxSkewSec` (recommended `60` s).
4. Load the token record by `tokenId` (from `api_tokens` or the in-memory `Map` loaded from static file storage).
5. Recompute `expectedSig` from the exact `rawBody` bytes and compare using `crypto.timingSafeEqual`.
6. Check `enabled === true` and `expires_at === null || nowMs < expires_at`.
7. Check `${tokenId}:${nonceHex}` is **not** in a bounded TTL replay cache (TTL ≥ `2 * maxSkewSec + 5` s). Insert **only after** signature verification succeeds so invalid requests cannot pollute memory.
8. Verify `allowed_databases` contains `"*"` or the requested `:slug` (`403` otherwise; `404` if `:slug` does not exist or is disabled).

### Key Derivation (Per Request)

```js
const nonceBuf = Buffer.from(nonceHex, "hex");
const ikm = Buffer.from(secret, "utf8");
const reqKey = Buffer.from(crypto.hkdfSync("sha256", ikm, nonceBuf, Buffer.from("db-proxy-v1-req", "utf8"), 32));
const resKey = Buffer.from(crypto.hkdfSync("sha256", ikm, nonceBuf, Buffer.from("db-proxy-v1-res", "utf8"), 32));
```

Because `nonceBuf` is fresh on every request, both `reqKey` and `resKey` are unique per request and distinct per direction — deterministic IVs never repeat a `(key, IV)` pair.

### Encrypted Request Body Format

```text
[12-byte reqIV][16-byte GCM authTag][ciphertext]
```

- `AAD`: `v1\n${METHOD.toUpperCase()}\n${pathname}\n${unixTs}\n${nonceHex}\nreq`
- Decrypted plaintext is a UTF-8 JSON object (`{ query, values, sessionId? }` or `{ isolationLevel? }` / `{ sessionId }`).

```js
const REQ_IV = Buffer.from("req\0\0\0\0\0\0\0\0\0", "ascii");

function decryptRequest(reqKey, rawBody, method, pathname, tsStr, nonceHex) {
  if (rawBody.length < 28 || !rawBody.subarray(0, 12).equals(REQ_IV)) {
    throw new Error("Invalid encrypted body");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", reqKey, REQ_IV);
  decipher.setAAD(Buffer.from(`v1\n${method.toUpperCase()}\n${pathname}\n${tsStr}\n${nonceHex}\nreq`, "utf8"));
  decipher.setAuthTag(rawBody.subarray(12, 28));
  return Buffer.concat([decipher.update(rawBody.subarray(28)), decipher.final()]);
}
```

### Encrypted Response Frame Format

Used for both streaming `/execute-sql` responses (multiple frames) and single-JSON responses (`/transaction/*`, `GET /:slug/ready`, post-auth errors — one `isFinal = 1` frame):

```text
[1-byte flags (0x00 = data, 0x01 = final)][4-byte uint32 BE ciphertextLen][16-byte GCM authTag][ciphertext]
```

- `iv`: 4-byte ASCII `"res\0"` + 8-byte `BigUInt64BE(frameSeq)` (`frameSeq` starts at `0`, increments by `1` per frame).
- `AAD`: `v1\n${pathname}\n${unixTs}\n${nonceHex}\nres\n${frameSeq}\n${isFinal ? 1 : 0}`

```js
function encryptFrame(resKey, frameSeq, isFinal, plaintextBuf, pathname, tsStr, nonceHex) {
  const iv = Buffer.allocUnsafe(12);
  iv.write("res\0", 0, 4, "ascii");
  iv.writeBigUInt64BE(BigInt(frameSeq), 4);

  const cipher = crypto.createCipheriv("aes-256-gcm", resKey, iv);
  cipher.setAAD(Buffer.from(`v1\n${pathname}\n${tsStr}\n${nonceHex}\nres\n${frameSeq}\n${isFinal ? 1 : 0}`, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);

  const header = Buffer.allocUnsafe(5);
  header.writeUInt8(isFinal ? 1 : 0, 0);
  header.writeUInt32BE(ciphertext.length, 1);
  return Buffer.concat([header, cipher.getAuthTag(), ciphertext]);
}
```

> Including `frameSeq` and `isFinal` in `AAD` prevents frame reordering, dropping, and silent stream truncation. Pre-auth errors (`401`, `413`, `415`) return plain `application/json` `{ "success": false, "error": "..." }` because no `resKey` is verified yet.

---

## 3. `mysql2/promise` Setup & Endpoints

### Pool Configuration per Database Slug

Create one lazy `mysql2/promise` pool per enabled database slug (stored in a `Map` to prevent prototype-key issues):

```js
const mysql = require("mysql2/promise");

const pool = mysql.createPool({
  host: cfg.host,
  port: cfg.port || 3306,
  database: cfg.database,
  user: cfg.username,
  password: cfg.password,
  timezone: cfg.timezone || "local",
  dateStrings: true,                  // preserve DATE/DATETIME strings across JSON
  multipleStatements: false,          // default false; enable true ONLY on slugs that need it
  supportBigNumbers: true,
  bigNumberStrings: false,            // safe ints stay numbers; large 64-bit ints become strings
  connectionLimit: cfg.poolMax || 20,
  maxIdle: Math.min(cfg.poolMax || 20, 10),
  idleTimeout: 60000,
  queueLimit: 100,
  waitForConnections: true,
  connectTimeout: 10000,
  enableKeepAlive: true,
  ...(cfg.ssl?.enabled ? { ssl: { rejectUnauthorized: true, ca: cfg.ssl.ca } } : {})
});
```

- Always serialize JSON with a `BigInt` replacer (`(_, v) => typeof v === "bigint" ? v.toString() : v`).
- Project `FieldPacket` metadata recursively (multi-statement results contain nested arrays with `null`/`undefined` for non-SELECT statements):
  `{ name, orgName, table, orgTable, db, type, flags, length, decimals, charsetNr }`.
- Store active transactions in a `Map` keyed by `crypto.randomUUID()`, bound to `{ tokenId, slug }`, with `idleTtlMs` / `maxTtlMs` reapers, an `inFlight` lock (`409` on overlapping queries), and a `maxActive < connectionLimit` reservation cap (`429`).
- On `commit` / `rollback`: remove the session from the `Map` **before** awaiting, then `conn.release()` on success or `conn.destroy()` on failure.
- On fatal socket errors (`PROTOCOL_CONNECTION_LOST`, `PROTOCOL_SEQUENCE_TIMEOUT`, `ECONNRESET`, `EPIPE`, `ETIMEDOUT`): drop the session and `conn.destroy()`.

### Endpoints

| Method & Path | Auth | Request Payload (decrypted) | Response |
|---|---|---|---|
| `GET /health` | None | — | Plain JSON `200 { "success": true, "status": "ok" }` |
| `GET /ready` | Optional | — | `200 { "success": true, "status": "ok" }` / `503 { "success": false, "status": "unavailable" }` (pings enabled pools with `SELECT 1`) |
| `GET /:slug/ready` | Bearer + scope | — | Encrypted JSON `200` / `503` (pings that slug) |
| `POST /:slug/execute-sql` | Bearer + scope | `{ "query": string, "values"?: any[], "sessionId"?: string }` | Encrypted NDJSON frame stream (`200`, see below) |
| `POST /:slug/transaction/start` | Bearer + scope | `{ "isolationLevel"?: string }` | Encrypted JSON `200 { "success": true, "sessionId": "<uuid>" }` |
| `POST /:slug/transaction/commit` | Bearer + scope | `{ "sessionId": "<uuid>" }` | Encrypted JSON `200 { "success": true }` |
| `POST /:slug/transaction/rollback` | Bearer + scope | `{ "sessionId": "<uuid>" }` | Encrypted JSON `200 { "success": true }` |

Allowed `isolationLevel` values (strict allowlist before executing `SET TRANSACTION ISOLATION LEVEL ...`):
`READ UNCOMMITTED`, `READ COMMITTED`, `REPEATABLE READ`, `SERIALIZABLE`.

### Streaming `POST /:slug/execute-sql` (O(1) Memory)

To avoid buffering huge result sets in proxy RAM, obtain a connection from `pool.getConnection()` (or the pinned transaction connection for `sessionId`), access its underlying callback connection (`const rawConn = conn.connection`), and run `rawConn.query({ sql, values, timeout })` **without** a callback:

- Track `stmtIndex = -1` and `stmtIsHeader = false`.
- On `'fields' (fields)`:
  - Increment `stmtIndex`.
  - Set `stmtIsHeader = (fields === undefined)`.
  - Append line: `{"t":"fields","s":<stmtIndex>,"fields":<null | FieldMeta[]>}\n`.
- On `'result' (rowOrHeader)`:
  - If `stmtIsHeader` (`INSERT`/`UPDATE`/`DELETE`): append `{"t":"result","s":<stmtIndex>,"d":<ResultSetHeader>}\n`.
  - Else (`SELECT`): append `{"t":"row","s":<stmtIndex>,"d":<Row>}\n`.
- Batch lines up to `~64 KB` or `100` rows, slice each chunk to ≤ `64 KB`, encrypt with `flags = 0x00`, and write to `res` with backpressure: if `!res.write(frame)`, call `rawConn.pause()` and `rawConn.resume()` on `res.once("drain", ...)`.
- On `'end'`: flush pending lines as `flags = 0x00` frames, then emit the final `flags = 0x01` frame containing:
  ```json
  {"t":"done"}
  ```
  End the response and `conn.release()`.
- On `'error' (err)`: flush any pending data frames, then emit the final `flags = 0x01` frame containing:
  ```json
  {"t":"error","error":"...","code":"ER_DUP_ENTRY","errno":1062,"sqlState":"23000"}
  ```
  Destroy the connection if fatal (`conn.destroy()`); otherwise release it.
- On client abort (`res.once("close")` before `res.writableEnded`): detach query listeners, destroy the connection (and drop the transaction session if pinned) so pool slots never leak.

> **Multi-statement support:** When a slug sets `multipleStatements: true`, `mysql2` fires `'fields'` → `'result'` sequentially for each statement on the same connection. Incrementing `s` (`0, 1, ...`) lets `@krvinay/express_api` reassemble nested `[rows0, rows1]` and `[fields0, fields1]` arrays with zero shape changes.

### HTTP Status Mapping

| Status | Meaning |
|---|---|
| `400` | Invalid JSON/body, invalid `query`/`values`/`sessionId`/`isolationLevel`, decrypt failure, or SQL error (non-streamed) |
| `401` | Missing/malformed header, unknown/disabled/expired token, timestamp skew, bad signature, or replayed nonce |
| `403` | Authenticated token not allowed for requested `:slug` |
| `404` | Unknown/disabled `:slug`, unknown route, or invalid/expired/unowned `sessionId` |
| `409` | Concurrent query or commit/rollback while a transaction already has an in-flight query |
| `413` | Request body exceeds configured `MAX_BODY_BYTES` |
| `415` | Wrong `Content-Type` (dynamic auth requires `application/vnd.dbproxy.enc+bin`) |
| `429` | Active transaction limit reached for `:slug` |
| `503` | Database unreachable / connection refused / access denied |
| `504` | Query timeout (`PROTOCOL_SEQUENCE_TIMEOUT` / `ER_QUERY_INTERRUPTED`) |
