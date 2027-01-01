/**
 * express api
 * Copyright(c) 2024-2025 Vinay Kumar
 * MIT Licensed
 */

import { Readable } from 'stream';
import { Op as SequelizeOp } from './operators';

declare namespace mysql {
    type QueryTypes =
        | 'SELECT'
        | 'INSERT'
        | 'UPDATE'
        | 'BULKUPDATE'
        | 'BULKDELETE'
        | 'DELETE'
        | 'UPSERT'
        | 'VERSION'
        | 'SHOWTABLES'
        | 'SHOWINDEXES'
        | 'DESCRIBE'
        | 'RAW'
        | 'FOREIGNKEYS';

    type QueryTypesMap = { readonly [K in QueryTypes]: K };

    class Sequelize {
        constructor(db_name?: string);
        authenticate(): Promise<void>;
        close(): Promise<void>;
        getDialect(): string;
        define(modelName: string, attributes: Record<string, any>, options?: Record<string, any>): any;
        model(modelName: string): any;
        sync(options?: { force?: boolean; alter?: boolean }): Promise<void>;
        drop(options?: Record<string, any>): Promise<void>;
        query<T = any>(sql: string, options?: { replacements?: any[] | object; type?: QueryTypes }): Promise<[T[], any]>;
        transaction<T>(callback: (t: Transaction) => Promise<T>): Promise<T>;
        transaction(options?: TransactionOptions, callback?: (t: Transaction) => Promise<any>): Promise<any>;
        addHook(hookName: string, fn: (...args: any[]) => void): void;
    }

    type TransactionOptions = {
        isolationLevel?: string;
        type?: string;
    };

    class Transaction {
        commit(): Promise<void>;
        rollback(): Promise<void>;
    }

    /**
     * MySQL1-compatible connection wrapper around a Sequelize connection,
     * as returned by req.getConnection() / mysql.getConnection().
     */
    interface Connection {
        /** Raw Sequelize instance behind this wrapper. */
        connection: Sequelize;

        // Escaping & formatting
        escapeId(...params: any[]): string;
        escape(value: any): string;
        format(sql: string, values?: any[]): string;
        raw(sql: string): object;

        // Promise based API
        querySync<T = any>(sql: string | object, ...params: any[]): Promise<T>;
        /** Stream rows incrementally as an objectMode Readable (works over proxy and direct MySQL). */
        queryStream(sql: string | object, ...params: any[]): Readable;
        beginTransactionSync(isolationLevel?: string): Promise<Connection>;
        commitSync(): Promise<void>;
        rollbackSync(): Promise<void>;

        // Callback based API (MySQL1 style)
        query<T = any>(sql: string | object, ...params: any[]): void;
        beginTransaction(callback: (err: Error | null, connection?: Connection) => void): void;
        commit(callback: (err: Error | null) => void): void;
        rollback(callback: (err: Error | null) => void): void;
    }

    /**
     * Ad-hoc database credentials, same shape as an entry in `src/config/database.js`.
     * For proxy connections, `host` must be an `http(s)://` URL (e.g. `https://proxy.example.com/hrms`)
     * and `token` must be `"<tokenId>.<secret>"` (or a function returning it).
     */
    interface ConnectionCredentials {
        host: string;
        port?: number;
        database?: string;
        username?: string;
        password?: string;
        token?: string | (() => string);
        pool?: { min?: number; max?: number; idle?: number; acquire?: number; evict?: number };
        timezone?: string;
        connectTimeout?: number;
        queryTimeout?: number;
        keepAlive?: boolean;
        dateStrings?: boolean;
        multipleStatements?: boolean;
        logging?: (sql: string, ...rest: any[]) => void;
    }

    type OrmConnectionCredentials = ConnectionCredentials & { models: string };

    interface OrmModels {
        sequelize: typeof Sequelize;
        Op: typeof SequelizeOp;
        QueryTypes: QueryTypesMap;
        connection: Sequelize;
        [model: string]: any;
    }

    function getConnection(db_name?: string | ConnectionCredentials): Connection;
    function getConnectionORM(db_name?: string | OrmConnectionCredentials): OrmModels;
    function closeConnection(credentials: ConnectionCredentials, options?: { force?: boolean; drainTimeoutMs?: number }): Promise<void>;
}

export = mysql;
