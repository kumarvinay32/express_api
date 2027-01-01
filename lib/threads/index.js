'use strict';

const { fork } = require("child_process");
const path = require("path");
const { resolveContainedPath } = require("../safePath");

let activeWorkers = 0;

const getMaxThreads = () => {
    const raw = process.env.EXPRESS_API_MAX_THREADS;
    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return null; // uncapped unless explicitly configured
    }
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

module.exports = (activity = 'index', execFunction = 'main', payload = {}, headers = {}, callback, timeout) => {
    if (typeof callback !== 'function') {
        callback = () => { };
    }

    // Fail fast on traversal / invalid identifiers before spawning a worker
    try {
        resolveContainedPath(path.resolve('activities'), activity, 'activity');
    } catch (err) {
        callback(err);
        return;
    }
    if (typeof execFunction !== 'string' || !execFunction.trim()) {
        callback(new Error('Invalid activity function name.'));
        return;
    }

    const maxThreads = getMaxThreads();
    if (maxThreads !== null && activeWorkers >= maxThreads) {
        const err = new Error('The server is currently busy handling other requests. Please try again in a moment.');
        err.code = 'THREAD_LIMIT_REACHED';
        err.statusCode = 503;
        callback(err);
        return;
    }

    activeWorkers += 1;
    const child = fork(path.join(__dirname, "subProcess.js"), {
        stdio: "inherit",
        execArgv: [],
    });

    let done = false;
    let exited = false;
    let killTimer = null;

    const decrementOnce = () => {
        if (exited) return;
        exited = true;
        activeWorkers = Math.max(0, activeWorkers - 1);
        if (killTimer) {
            clearTimeout(killTimer);
            killTimer = null;
        }
    };

    const terminateChild = () => {
        if (exited) return;
        try {
            child.kill('SIGTERM');
        } catch {
            return;
        }
        killTimer = setTimeout(() => {
            if (!exited) {
                try {
                    child.kill('SIGKILL');
                } catch {
                    // ignore
                }
            }
        }, 2000);
        killTimer.unref?.();
    };

    const finish = (err, result) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        terminateChild();
        callback(err, result);
    };

    const safeTimeout = (typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0)
        ? Math.min(Math.floor(timeout), 2147483647)
        : 0;
    const timer = safeTimeout > 0 ? setTimeout(() => {
        finish(new Error(`Thread timeout: "${activity}.${execFunction}" did not respond within ${safeTimeout}ms`));
    }, safeTimeout) : null;

    child.on('message', (resp) => {
        if (typeof resp === "object" && resp !== null && Object.hasOwnProperty.call(resp, 'error') && resp.error) {
            const err = new Error(resp.message || "Something went wrong!");
            if (typeof resp.code === 'string') {
                err.code = resp.code;
            }
            if (Number.isInteger(resp.statusCode) && resp.statusCode >= 400 && resp.statusCode <= 599) {
                err.statusCode = resp.statusCode;
            }
            finish(err);
        } else {
            finish(undefined, resp);
        }
    });
    child.on('error', (err) => finish(err));
    child.on('exit', (code, signal) => {
        decrementOnce();
        if (!done) {
            finish(new Error(`Thread "${activity}.${execFunction}" exited unexpectedly (code: ${code}, signal: ${signal})`));
        }
    });
    child.send({ activity, execFunction, payload, headers });
};
