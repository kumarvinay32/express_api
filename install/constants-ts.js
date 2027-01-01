"use strict";

/**
 * TypeScript project templates.
 * Used by the installer instead of the JavaScript templates (constants.js)
 * when the target project is a TypeScript project.
 */

const appConfig = `'use strict';

import { Request } from 'express';

/**
 * Request Initializer
 * -------------------------------
 * Configures request-level settings and utilities. Enriches the \`req\`
 * object with configuration, security, localization, database bindings,
 * and centralized logging.
 */
export default (req: Request) => {

    /**
     * Centralized configuration controlling application behavior
     * for the lifetime of a single request.
     */
    req.config = {

        // Attach common utility helpers to \`req.util\`
        bindUtil: false,

        // Attach database helpers: req.getConnection(), req.getConnectionORM(), req.closeConnection()
        bindDatabase: false,

        // Disable console.log / console.info output globally when set to true
        disableConsoleLog: false,
        disableConsoleInfo: false,

        // Automatically wrap responses in a standard API format
        // { error, code, message, timestamp, data }
        autoFormatResponse: true,

        // Default HTTP status code used for handled errors
        responseErrorCode: 422,

        // Enable or disable built-in security header handling
        enable_security_header: true,

        // Additional custom response headers
        headers: {
            "Server": "Unknown"
        },

        // Allowed CORS origins (explicit allowlist — never use '*' in production)
        allowedOrigins: [],

        // Allowed HTTP methods for CORS
        allowedMethods: 'GET, POST, PUT, DELETE, OPTIONS',

        // Whitelisted request headers accepted from clients like token etc
        allowedHeaders: [],

        // Enable or disable multilingual support
        lang: true,

        // Determine request language dynamically (falls back to English)
        lang_var: (req: Request) => req.getEnv('app_lng') || 'en',

        // Default application language
        lang_default: 'en',

        // Generic database error message exposed to clients
        db_error_message: "MYSQL_ERROR",

        // URLs that do NOT require token-based authentication
        whitelist_urls: new Set([
            "user/login"
        ])
    };

    /**
     * Centralized Request / Response Logger
     * Logs execution time, request metadata, request payload,
     * response data, and error information.
     */
    req.response_logger = (req: Request, err: Error | null | undefined, res: any) => {

        // Calculate total request execution duration
        const execution_duration =
            (req.end_timestamp as Date).getTime() - req.begin_timestamp.getTime();

        // Green: < 250ms | Yellow: 250-500ms | Red: > 500ms
        const colour =
            execution_duration > 500 ? 31 :
                (execution_duration < 250 ? 32 : 33);

        console.info(
            \`\\x1b[\${colour}m%s\\x1b[0m\`,
            \`\${req.method} \${req.getEnv('req-url')} :- \` +
            \`\${Math.floor(execution_duration / 1000)}s \` +
            \`\${execution_duration % 1000}ms\`
        );

        const log = {
            url: req.getEnv('url'),
            method: req.method,
            execution_duration,
            remote_addr: req.getEnv("remote-addr"),
            user_agent: req.getEnv('user-agent'),
            status: res && typeof res === 'object' ? res.code : undefined,
            error_code: err ? (err.code || err.name) : undefined
        };

        // Log metadata only (avoid dumping raw req.data / res_data / credentials / PII)
        console.log('req_res', log);

        const dbErr: any = err;
        const isDbError = Boolean(
            dbErr && (
                dbErr.isDatabaseError ||
                (typeof dbErr.name === 'string' && dbErr.name.includes('Sequelize')) ||
                dbErr.sqlState ||
                typeof dbErr.errno === 'number'
            )
        );
        if (isDbError) {
            console.log('mysql_errors', {
                ...log,
                name: dbErr.name,
                code: dbErr.code,
                errno: dbErr.errno,
                sqlState: dbErr.sqlState,
                message: dbErr.message,
                stack: dbErr.stack
            });
        } else if (err) {
            console.log('errors', {
                ...log,
                name: err.name,
                message: err.message,
                stack: err.stack
            });
        }
    };

    /**
     * Alias for threaded or asynchronous logging use cases
     */
    req.thread_response_logger = req.response_logger;
};
`;

const database = `/** ===Define Database Connections (read credentials from process.env)=== */
const databases = {
    default: {
        /** Connection credentials from environment variables */
        host: process.env.DB_HOST || 'localhost',
        username: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,

        /** Optional proxy database configuration */
        // token: process.env.PROXY_DB_TOKEN, // "<tokenId>.<secret>" (dynamic HMAC + AES-256-GCM)
        // host: process.env.PROXY_DB_URL,    // "https://proxy.example.com/db-slug"

        connectTimeout: 60 * 1000,
        pool: {
            min: 2,
            max: 20,
            idle: 30000,
            acquire: 30000,
            evict: 1000
        },
        logging: mysql_log
    }
};

/** === MySQL Logger === */
function mysql_log(_sql: string, benchmark?: number) {
    // Log timing only by default to avoid leaking inline query parameters / PII
    if (process.env.NODE_ENV !== 'production') {
        console.log('sql_ms', benchmark);
    }
}

export default databases;
`;

const en = `export default {
    API_NOT_FOUND: \`API "?" not found.\`,
    MYSQL_ERROR: \`We are facing some technical difficulties, Please try later.\`,
    UNAUTHORIZED: \`Unauthorized access.\`,
    APP_WORKING: \`Working...\`,
}
`;

const hi = `export default {
    API_NOT_FOUND: \`ए पी आई "?" नहीं मिला।\`,
    MYSQL_ERROR: \`हमें कुछ तकनीकी कठिनाइयों का सामना करना पड़ रहा है, कृपया बाद में प्रयास करें।\`,
    UNAUTHORIZED: \`अनाधिकृत उपयोग।\`,
    APP_WORKING: \`काम कर रहा है...\`,
}
`;

const routes = `import { Router, Request, Response, NextFunction } from 'express';
import util from '../helpers';
import authenticate from '../helpers/authenticate';

const routes = Router();

/**
 * Construct path to Route actions.
 *
 * routes.<get|post|put|delete>('<Url path>', ...<Middlewares>, <action>);
 *
 */

routes.all("/", (req: Request, res: Response, next: NextFunction) => {
    res.json({
        message: "APP_WORKING"
    });
});

routes.use(authenticate());

routes.all("/thread", async (req: Request, res: Response, next: NextFunction) => {
    const tresp = await util.execNewThreadSync(req);
    res.json(tresp);
});

export default routes;
`;

const authenticate = `import { Request, Response, NextFunction } from 'express';

export interface AuthenticateOptions {
    [key: string]: any;
}

const normalizeUrl = (value: unknown): string => String(value || '').replace(/^\\/+|\\/+$/g, '').toLowerCase();

const isWhitelisted = (whitelist: unknown, reqUrl: string): boolean => {
    const target = normalizeUrl(reqUrl);
    if (whitelist instanceof Set) {
        for (const entry of whitelist) {
            if (normalizeUrl(entry) === target) return true;
        }
        return false;
    }
    if (Array.isArray(whitelist)) {
        return whitelist.some((entry) => normalizeUrl(entry) === target);
    }
    return false;
};

export default (options: AuthenticateOptions = {}) => {
    return async function (req: Request, res: Response, next: NextFunction) {
        try {
            if (req.method === 'OPTIONS') return next();
            req.auth = null;
            const req_url: string = req.getEnv('url');
            const auth_check: boolean = !isWhitelisted(req.config?.whitelist_urls, req_url);
            if (auth_check) {
                const authHeader = String(req.getEnv('Authorization') || '');
                const match = authHeader.match(/^Bearer\\s+(.+)$/i);
                const token = match ? match[1].trim() : '';
                if (!token) {
                    const err: any = new Error('UNAUTHORIZED');
                    err.statusCode = 401;
                    throw err;
                }
                /** Write your authentication logic here (verify token and populate req.auth). */
                const err: any = new Error('Authentication middleware is not configured.');
                err.statusCode = 501;
                throw err;
            }
            next();
        } catch (error: any) {
            if (error?.statusCode !== 501) {
                req.forceLogin = true;
            }
            next(error);
        }
    };
};
`;

const helpers = `import util from "@krvinay/express_api/util";
import threads from "@krvinay/express_api/threads";
import { Request } from "express";

class commonFunctions extends util {

    /**
     * @param req Express Request
     * @param activity Activity file name
     * @param execFunction Function name defined on Activity class
     * @param payload payload to be passed over function
     * @param callback callback function containing error and response as parameter.
     */
    static execNewThread(req: Request, activity: string, execFunction: string, payload: object, callback: (err: Error | null | undefined, resp?: any) => void) {
        // Do not forward sensitive auth/cookie headers to background workers by default
        const safeHeaders = { ...req.headers };
        delete safeHeaders.authorization;
        delete safeHeaders.cookie;
        threads(activity, execFunction, payload, safeHeaders, (err, resp) => {
            callback(err, resp);
        });
    }

    /**
     * @param req Express Request
     * @param activity Activity file name
     * @param execFunction Function name defined on Activity class
     * @param payload payload to be passed over function
     * @return response object after executing the provided function.
     * @throws Error Object on error event.
     */
    static async execNewThreadSync(req: Request, activity: string = 'index', execFunction: string = 'main', payload: object = {}): Promise<any> {
        return new Promise((resolve, reject) => {
            commonFunctions.execNewThread(req, activity, execFunction, payload, (err, data) => {
                if (err) { reject(err); } else { resolve(data); }
            });
        });
    }

    /**
     * Gets an environment variable from available sources, and provides emulation
     * for unsupported or inconsistent environment variables.
     *
     * @param req Node Express request object.
     * @param key Environment variable name.
     * @return Environment variable setting.
     */
    static env(req: Request, key: string): string {
        return req.getEnv(key) || '';
    }

    /** Define your non database common function here */
}

export default commonFunctions;
`;

const activities = `class Activities {

    /**
     * @param req Request-like object (db, util, config, writeLog, etc.)
     * @param payload Data sent from the calling route
     */
    static async main(req: any, payload: any) {
        try {
            return { message: "Response from thread", ...payload };
        } catch (err) {
            console.log(err);
            throw err;
        }
    }

}

export default Activities;
`;

const models = `import mysql from "@krvinay/express_api/mysql";

/**
 * Return Mysql connection for default database configuration.
 * This will allow you to execute raw sqls.
 * for detailed document see: https://www.npmjs.com/package/@krvinay/mysql
 */
export default mysql.getConnection();

// Or connect with ad-hoc credentials instead of a configured db name
// (same shape as src/config/database.js; connection is cached per credentials):
// export default mysql.getConnection({ host, username, password, database });

/**
 * Return Sequelize models for default database configuration.
 * This will allow you to execute raw sqls as well as Sequelize ORM.
 * for detailed document see: https://sequelize.org
 */
// export default mysql.getConnectionORM('default');
`;

const server = `import 'dotenv/config';
import http from 'http';
import express, { json, urlencoded } from 'express';
import api from '@krvinay/express_api';

const server = express();
const PORT = Number(process.env.PORT) || 8080;

server.use(json({ limit: '1mb' }));
server.use(urlencoded({ limit: '1mb', extended: true }));
server.use(api);

const httpServer = http.createServer(server);

let isShuttingDown = false;
async function shutdown(signal: string): Promise<void> {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.info(\`\\n\${signal} received — beginning graceful shutdown…\`);

    httpServer.close(async () => {
        console.info('HTTP server closed.');
        process.exit(0);
    });

    setTimeout(() => {
        console.error('Shutdown timed out — forcing exit');
        process.exit(1);
    }, 15_000).unref();
}

httpServer.on('error', (err: Error) => {
    console.error(\`HTTP server error: \${err.message}\`);
    process.exit(1);
});

httpServer.listen(PORT, () => console.info(\`Server running on http://127.0.0.1:\${PORT}\`));

process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
process.on("SIGINT", () => { void shutdown("SIGINT"); });
`;

const tsconfig = (src) => JSON.stringify({
    compilerOptions: {
        target: "ES2020",
        module: "nodenext",
        moduleResolution: "nodenext",
        esModuleInterop: true,
        strict: true,
        skipLibCheck: true,
        resolveJsonModule: true,
    },
    include: [`${src}/**/*`, "server.ts"],
    exclude: ["node_modules"],
}, null, 2) + "\n";

module.exports = { appConfig, database, en, hi, routes, helpers, authenticate, activities, models, server, tsconfig };
