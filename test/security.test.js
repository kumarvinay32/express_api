"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const EventEmitter = require("node:events");
const { resolveContainedPath, resolveRootDir } = require("../lib/safePath");
const loggerInit = require("../lib/config/logger");
const languageHandler = require("../lib/lib/languageHandler");
const securityHandler = require("../lib/lib/securityHandler");
const requestHandler = require("../lib/lib/requestHandler");
const errorHandler = require("../lib/lib/errorHandler");
const getEnvInit = require("../lib/lib/getEnv");
const favicon = require("../lib/lib/favicon");
const threads = require("../lib/threads");
const util = require("../lib/util");
const constantsJs = require("../install/constants");
const constantsTs = require("../install/constants-ts");

function withTempDir(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exp-api-sec-"));
    try {
        return fn(dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test("#1/#2/#3 safePath blocks traversal, absolute paths, null bytes, and symlinks", () => {
    withTempDir((dir) => {
        const base = path.join(dir, "base");
        const outside = path.join(dir, "outside.js");
        fs.mkdirSync(base, { recursive: true });
        fs.writeFileSync(outside, "module.exports = 'pwn';");
        fs.symlinkSync(outside, path.join(base, "escape.js"));

        assert.throws(() => resolveContainedPath(base, "../outside.js", "t"));
        assert.throws(() => resolveContainedPath(base, "/etc/passwd", "t"));
        assert.throws(() => resolveContainedPath(base, "ok\0.js", "t"));
        assert.throws(() => resolveContainedPath(base, "escape.js", "t"));
        assert.equal(resolveContainedPath(base, "nested/ok.log", "t"), path.join(fs.realpathSync(base), "nested/ok.log"));
    });
});

test("#1 & #10 languageHandler blocks header traversal, handles Accept-Language, removes global.formatMessage", () => {
    withTempDir((dir) => {
        const langDir = path.join(dir, "lang");
        fs.mkdirSync(langDir, { recursive: true });
        fs.writeFileSync(path.join(langDir, "en.js"), "module.exports = { HI: 'Hello ?' };");
        fs.writeFileSync(path.join(langDir, "hi.js"), "module.exports = { HI: 'Namaste ?' };");
        fs.writeFileSync(path.join(dir, "secret.js"), "throw new Error('ARBITRARY_REQUIRE');");

        const mkReq = (hdr) => ({
            _lang_dir: langDir,
            config: { lang: true, lang_var: "app_lng", lang_default: "en" },
            getEnv: () => hdr,
        });

        const r1 = mkReq("../../secret");
        languageHandler(r1);
        assert.equal(r1.app_lang, "en");
        assert.equal(r1.formatMessage("HI", "A"), "Hello A");
        assert.equal(global.formatMessage, undefined);

        const r2 = mkReq("hi-IN,hi;q=0.9");
        languageHandler(r2);
        assert.equal(r2.app_lang, "hi");
        assert.equal(r2.formatMessage("HI", "B"), "Namaste B");
    });
});

test("#2 & #24 req.writeLog stays inside logs dir (sync) and handles circular objects", () => {
    withTempDir((dir) => {
        const logsDir = path.join(dir, "logs");
        const req = { _logs_dir: logsDir, config: {} };
        loggerInit(req);

        assert.throws(() => req.writeLog("../../outside", "boom", false));
        const circular = { a: 1 };
        circular.self = circular;
        req.writeLog("payments/refunds", circular, false);
        const content = fs.readFileSync(path.join(logsDir, "payments/refunds.log"), "utf8");
        assert.match(content, /\[Circular\]/);
    });
});

test("#3 threads rejects traversal before forking", () => {
    let err;
    threads("../config/database", "main", {}, {}, (e) => { err = e; });
    assert.ok(err);
    assert.match(err.message, /escapes|Invalid/);
});

test("#4/#16/#23 securityHandler enforces wildcard scheme, port, public suffixes, trace ID, and HTTPS-only HSTS", () => {
    const { isAllowedOrigin, sanitizeTraceId } = securityHandler;
    assert.equal(isAllowedOrigin("https://api.example.com", ["https://*.example.com"]), true);
    assert.equal(isAllowedOrigin("http://api.example.com", ["https://*.example.com"]), false);
    assert.equal(isAllowedOrigin("https://api.example.com:8443", ["https://*.example.com"]), false);
    assert.equal(isAllowedOrigin("https://evil.co.uk", ["https://*.co.uk"]), false);
    assert.notEqual(sanitizeTraceId("bad\r\nid with spaces"), "bad\r\nid with spaces");
    assert.equal(sanitizeTraceId("req_123-abc:1"), "req_123-abc:1");

    const setHeaders = new Map();
    const res = {
        removeHeader() {},
        setHeader: (k, v) => setHeaders.set(k.toLowerCase(), v),
    };
    const req = { method: "GET", secure: false, headers: { origin: "http://api.example.com" }, config: { allowedOrigins: ["https://*.example.com"] } };
    securityHandler(req, res, () => {});
    assert.equal(setHeaders.has("strict-transport-security"), false);
    assert.equal(setHeaders.has("access-control-allow-origin"), false);
});

test("#6/#25/#31 util blocks prototype pollution, allows unrestricted generate_password lengths, removes md5/SHA1, adds sha256", () => {
    const merged = util.obj_merge({}, JSON.parse('{"__proto__":{"polluted":true},"ok":1}'));
    assert.equal(({}).polluted, undefined);
    assert.equal(merged.ok, 1);
    const pAn = util.generate_password(40, "AN");
    assert.equal(pAn.length, 40);
    assert.match(pAn, /^[0-9A-Z]{40}$/);
    const pAaN = util.generate_password(120, "AaN");
    assert.equal(pAaN.length, 120);
    assert.match(pAaN, /^[0-9A-Za-z]{120}$/);
    assert.equal(util.generate_password(0, "AaN"), "");
    assert.equal(util.md5, undefined);
    assert.equal(util.SHA1, undefined);
    assert.equal(util.sha256("abc").length, 64);
});

test("#9 scaffold templates have hardened defaults", () => {
    for (const tpl of [constantsJs, constantsTs]) {
        assert.equal(tpl.appConfig.includes("allowedOrigins: ['*']"), false);
        assert.equal(tpl.appConfig.includes("bindUtil: false"), true);
        assert.equal(tpl.appConfig.includes("bindDatabase: false"), true);
        assert.equal(tpl.appConfig.includes("whitelist_urls: new Set(["), true);
        assert.equal(tpl.appConfig.includes("req.writeLog('mysql_errors'"), true);
        assert.equal(tpl.appConfig.includes("JSON.stringify(req.data)"), false);
        assert.equal(tpl.server.includes("50mb"), false);
        assert.equal(tpl.database.includes("idle: 200"), false);
        assert.equal(tpl.helpers.includes("delete safeHeaders.authorization"), true);
    }
});

test("threads enforces EXPRESS_API_MAX_THREADS only when set with user-friendly 503 error", () => {
    const Module = require("node:module");
    const cp = require("node:child_process");
    const origLoad = Module._load;
    const fakeChild = Object.assign(new EventEmitter(), {
        send() {},
        kill() {
            this.emit("exit", 0, "SIGTERM");
        },
    });
    const origFork = cp.fork;
    cp.fork = () => fakeChild;
    const threadsPath = require.resolve("../lib/threads/index");
    delete require.cache[threadsPath];
    const prevMax = process.env.EXPRESS_API_MAX_THREADS;
    process.env.EXPRESS_API_MAX_THREADS = "1";
    try {
        Module._load = origLoad;
        const runThread = require("../lib/threads/index");
        runThread("index", "main", {}, {}, () => {});
        let limitErr = null;
        runThread("index", "main", {}, {}, (err) => { limitErr = err; });
        assert.ok(limitErr);
        assert.equal(limitErr.code, "THREAD_LIMIT_REACHED");
        assert.equal(limitErr.statusCode, 503);
        assert.equal(limitErr.message, "The server is currently busy handling other requests. Please try again in a moment.");
        fakeChild.emit("exit", 0, null);
    } finally {
        cp.fork = origFork;
        delete require.cache[threadsPath];
        if (prevMax === undefined) delete process.env.EXPRESS_API_MAX_THREADS;
        else process.env.EXPRESS_API_MAX_THREADS = prevMax;
    }
});

test("bindDatabase and bindUtil default to false when omitted from appConfig", () => {
    const Module = require("node:module");
    withTempDir((dir) => {
        const cfgDir = path.join(dir, "src", "config");
        fs.mkdirSync(cfgDir, { recursive: true });
        fs.writeFileSync(path.join(cfgDir, "appConfig.js"), "module.exports = (req) => { req.config = {}; };");
        const prevRoot = process.env.APP_ROOT;
        const prevSrc = process.env.SRC;
        const origLoad = Module._load;
        process.env.APP_ROOT = dir;
        process.env.SRC = "src";
        Module._load = (request, parent, isMain) => {
            if (request === "dotenv") return { config() {} };
            return origLoad(request, parent, isMain);
        };
        const cfgIndexPath = require.resolve("../lib/config/index");
        delete require.cache[cfgIndexPath];
        try {
            const loaded = require("../lib/config/index");
            assert.equal(loaded.util, undefined);
            assert.equal(loaded.getConnection, undefined);
            assert.equal(loaded.getConnectionORM, undefined);
            assert.equal(loaded.closeConnection, undefined);
        } finally {
            Module._load = origLoad;
            delete require.cache[cfgIndexPath];
            if (prevRoot === undefined) delete process.env.APP_ROOT;
            else process.env.APP_ROOT = prevRoot;
            if (prevSrc === undefined) delete process.env.SRC;
            else process.env.SRC = prevSrc;
        }
    });
});

test("#11/#15/#21 requestHandler flips req.data, handles data:null, masks DB errors; errorHandler blocks open redirect", () => {
    const req = {
        body: { role: "user", a: 1 },
        query: { role: "admin", q: "ok" },
        config: { autoFormatResponse: true, db_error_message: "DB_ERROR" },
        response_logger() {},
    };
    let sent = null;
    const res = {
        statusCode: 200,
        headers: {},
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
        status(c) { this.statusCode = c; return this; },
        send(b) { sent = b; },
    };
    requestHandler(req, res, () => {});
    assert.equal(req.data.role, "user");
    assert.equal(req.data.q, "ok");

    res._err_obj = Object.assign(new Error("ER_DUP"), { sqlState: "23000", errno: 1062 });
    res.send(JSON.stringify({ error: true, message: "Duplicate entry", data: null }));
    const parsed = JSON.parse(sent);
    assert.equal(parsed.message, "DB_ERROR");
    assert.equal(parsed.data, null);
    assert.match(res.headers["content-type"], /application\/json/);

    // Open redirect blocked in production
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
        let redirected = null;
        let jsonOut = null;
        const errRes = {
            headersSent: false,
            forceRedirect: true,
            redirectUrl: "https://evil.example.com/steal",
            redirect(code, url) { redirected = { code, url }; },
            json(obj) { jsonOut = obj; },
        };
        errorHandler(new Error("boom"), { config: { allowedOrigins: [] } }, errRes, () => {});
        assert.equal(redirected, null);
        assert.equal(jsonOut.error, true);

        errRes.redirectUrl = "/login?next=/home";
        errorHandler(new Error("internal secret"), { config: { allowedOrigins: [] } }, errRes, () => {});
        assert.equal(redirected.url, "/login?next=/home&error_message=Internal%20server%20error");

        errRes.redirectUrl = "/login?next=/home";
        errorHandler(Object.assign(new Error("bad"), { statusCode: 400 }), { config: { allowedOrigins: [] } }, errRes, () => {});
        assert.equal(redirected.url, "/login?next=/home&error_message=bad");
    } finally {
        process.env.NODE_ENV = prevEnv;
    }
});

test("#16 getEnv ignores spoofed X-Forwarded-For when trust proxy is off", () => {
    const req = {
        originalUrl: "/test",
        protocol: "http",
        secure: false,
        ip: "203.0.113.99",
        socket: { remoteAddress: "127.0.0.1", localPort: 8080 },
        get: (k) => (k === "x-forwarded-for" ? "1.2.3.4" : ""),
        app: { get: () => false },
    };
    getEnvInit(req);
    assert.equal(req.getEnv("remote-addr"), "127.0.0.1");
    req.app.get = () => true;
    assert.equal(req.getEnv("remote-addr"), "203.0.113.99");
});

test("#26 favicon uses req.path and sends empty body on HEAD", async () => {
    await new Promise((resolve, reject) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exp-api-fav-"));
        const iconPath = path.join(dir, "favicon.svg");
        fs.writeFileSync(iconPath, "<svg/>");
        const mw = favicon(iconPath);
        const res = {
            headers: {},
            setHeader(k, v) { this.headers[k] = v; },
            end(body) {
                try {
                    assert.equal(res.statusCode, 200);
                    assert.equal(body, undefined);
                    resolve();
                } catch (err) {
                    reject(err);
                } finally {
                    fs.rmSync(dir, { recursive: true, force: true });
                }
            },
        };
        mw({ path: "/favicon.ico", method: "HEAD" }, res, reject);
    });
});

test("#30 resolveRootDir honors APP_ROOT", () => {
    const prev = process.env.APP_ROOT;
    process.env.APP_ROOT = "/tmp/custom-app-root";
    try {
        assert.equal(resolveRootDir(__dirname), path.resolve("/tmp/custom-app-root"));
    } finally {
        if (prev === undefined) delete process.env.APP_ROOT;
        else process.env.APP_ROOT = prev;
    }
});

test("remediation checks: errorHandler 422 masking & all-env redirects, 404 query strip, logger CRLF escape, util guards, PaaS suffixes, SRC check, templates", () => {
    const { PathSecurityError, validateSrcDir } = require("../lib/safePath");
    const notFoundHandler = require("../lib/lib/404Handler");

    // 1. errorHandler masks PathSecurityError even when responseErrorCode is 422 in production
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
        let out = null;
        errorHandler(
            new PathSecurityError("Invalid path: /secret/dir"),
            { config: { responseErrorCode: 422, allowedOrigins: [] } },
            { headersSent: false, json(b) { out = b; } },
            () => {}
        );
        assert.equal(out.message, "Internal server error");

        // headersSent calls next(err)
        let forwarded = null;
        const sentErr = new Error("late");
        errorHandler(sentErr, { config: {} }, { headersSent: true }, (e) => { forwarded = e; });
        assert.equal(forwarded, sentErr);
    } finally {
        process.env.NODE_ENV = prevEnv;
    }

    // 2. Open-redirect blocked even outside production, control chars rejected, trimmed URL used
    process.env.NODE_ENV = "development";
    try {
        let redirected = null;
        let jsonOut = null;
        const res = {
            headersSent: false,
            forceRedirect: true,
            redirectUrl: "https://evil.example.com/phish",
            redirect(code, url) { redirected = { code, url }; },
            json(b) { jsonOut = b; },
        };
        errorHandler(new Error("x"), { config: { allowedOrigins: [] } }, res, () => {});
        assert.equal(redirected, null);
        assert.equal(jsonOut.error, true);

        res.redirectUrl = "/\t/evil.example.com";
        errorHandler(new Error("x"), { config: { allowedOrigins: [] } }, res, () => {});
        assert.equal(redirected, null);

        res.redirectUrl = "  /login  ";
        errorHandler(new Error("oops"), { config: { allowedOrigins: [] } }, res, () => {});
        assert.equal(redirected.url, "/login?error_message=oops");
    } finally {
        process.env.NODE_ENV = prevEnv;
    }

    // 3. 404Handler omits query string from message
    let nfBody = null;
    notFoundHandler(
        { path: "/missing", originalUrl: "/missing?token=supersecret" },
        { json(b) { nfBody = b; } },
        () => {}
    );
    assert.equal(nfBody.message.includes("supersecret"), false);
    assert.match(nfBody.message, /\/missing/);

    // 4. req.writeLog escapes CR/LF in string messages
    withTempDir((dir) => {
        const logsDir = path.join(dir, "logs");
        const req = { _logs_dir: logsDir, config: {} };
        loggerInit(req);
        req.writeLog("app", "line1\r\nFAKE: injected", false);
        const content = fs.readFileSync(path.join(logsDir, "app.log"), "utf8");
        assert.equal(content.includes("line1\\r\\nFAKE: injected"), true);
    });

    // 5. util.combine/sortByKey ignore prototype keys & mapTree handles __proto__/constructor IDs
    const inheritedArr = Object.create({ protoKey: { id: "bad", v: 1 } });
    inheritedArr[0] = { id: "ok", v: { sub: "yes" } };
    assert.deepEqual(util.combine(inheritedArr, "{n}.id", "{n}.v.sub"), { ok: "yes" });
    const tree = util.mapTree([
        { id: "constructor", parent_id: "0", name: "root" },
        { id: "__proto__", parent_id: "constructor", name: "child" },
    ]);
    assert.equal(tree.length, 1);
    assert.equal(tree[0].children.length, 1);

    // 6. securityHandler blocks PaaS wildcard domains
    assert.equal(securityHandler.isAllowedOrigin("https://evil.github.io", ["https://*.github.io"]), false);
    assert.equal(securityHandler.isAllowedOrigin("https://evil.vercel.app", ["https://*.vercel.app"]), false);

    // 7. validateSrcDir allows "/" and relative dirs, rejects traversal
    assert.equal(validateSrcDir("/"), "/");
    assert.equal(validateSrcDir("src"), "src");
    assert.throws(() => validateSrcDir("../outside"));
    assert.throws(() => validateSrcDir("/etc"));

    // 8. Templates: database uses process.env, .gitignore omits database.js/ts, authenticate fails closed
    for (const tpl of [constantsJs, constantsTs]) {
        assert.equal(tpl.database.includes("process.env.DB_PASSWORD"), true);
        assert.equal(tpl.authenticate.includes("statusCode = 401"), true);
        assert.equal(tpl.authenticate.includes("statusCode = 501"), true);
    }
    assert.equal(constantsJs.gitignore.includes("database.js"), false);
    assert.equal(constantsJs.gitignore.includes("database.ts"), false);
});
