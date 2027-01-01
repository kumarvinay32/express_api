/**
 * express api
 * Copyright(c) 2024-2025 Vinay Kumar
 * MIT Licensed
 */

import { Handler } from 'express';
import Util = require('./util');
import Mysql = require('./mysql');

/**
 * Everything the framework adds to the Express request object,
 * available in every route handler, middleware and activity.
 */
declare module 'express-serve-static-core' {
    interface Request {
        /** Merged request payload: `{ ...req.query, ...req.body }` (body takes precedence over query). */
        data: Record<string, any>;

        /** Application config from `appConfig` (the `databases` key is removed per request). */
        config: Record<string, any>;

        /** Static utility helpers (pluralize, date, uuid, sha256, …). */
        util: typeof Util;

        /** MySQL1-compatible wrapper for raw SQL over the named database (defaults to `'default'`), or an ad-hoc credentials object. Raw Sequelize instance is available via `.connection`. */
        getConnection(db_name?: string | Mysql.ConnectionCredentials): Mysql.Connection;

        /** Load Sequelize models into an isolated object (`orm.<ModelName>`). See `Mysql.getConnectionORM`. */
        getConnectionORM(db_name?: string | Mysql.OrmConnectionCredentials): Mysql.OrmModels;

        /** Close and evict a cached ad-hoc database connection pool (defers closing while active unless `{ force: true }`). */
        closeConnection(credentials: Mysql.ConnectionCredentials, options?: { force?: boolean; drainTimeoutMs?: number }): Promise<void>;

        /** Request-level environment info: `'host'`, `'remote-addr'`, `'url'`, `'base-url'`, `'full-url'`, `'https'`, `'protocol'`, or any header name. */
        getEnv(key: string): any;

        /**
         * Write synchronously to `src/logs/<fname>.log` (strictly contained within `src/logs/`).
         * Call with a single argument to write to `debug.log`.
         * @param append append (default) or overwrite the log file.
         */
        writeLog(fname_or_message: any, message?: any, append?: boolean): void;

        /** Translate a message key using the active language file; supports `?` placeholders. */
        formatMessage(key: string, ...values: any[]): string;

        /** Called after every response — override in `appConfig` for custom logging. */
        response_logger(req: Request, err: Error | null | undefined, response: any): void;

        /** Called after every thread/activity response — override in `appConfig`. */
        thread_response_logger(req: Request, err: Error | null | undefined, response: any): void;

        /** Active language code (`'en'`, `'hi'`, …) when `lang` is enabled. */
        app_lang?: string;

        /** Raw key → string map for the active language. */
        _lng_messages?: Record<string, string>;

        /** process.env.NODE_ENV */
        NODE_ENV: string;

        /** When the request arrived. */
        begin_timestamp: Date;

        /** When the response was sent. */
        end_timestamp?: Date;

        /** Set by authentication middleware or the response formatter when a `forceLogin` response is returned. */
        forceLogin?: boolean;

        /** Authenticated user/session payload set by authentication middleware. */
        auth?: any;
    }
}

/**
 * The framework middleware — mount it on your Express app:
 * ```js
 * server.use(require("@krvinay/express_api"));
 * ```
 * Utilities are available as subpath imports:
 * `@krvinay/express_api/util`, `@krvinay/express_api/threads`, `@krvinay/express_api/mysql`.
 */
declare const expressApi: Handler;

export = expressApi;
