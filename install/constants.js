"use strict";

/**
 * JavaScript project templates.
 * Used by the installer/CLI (install/scaffold.js) when scaffolding a
 * JavaScript project. TypeScript templates live in constants-ts.js.
 */

const appConfig = `'use strict';

/**
 * Request Initializer
 * -------------------------------
 * This module configures request-level settings and utilities.
 * It enriches the \`req\` object with configuration, security,
 * localization, database bindings, and centralized logging.
 */
module.exports = (req) => {

    /**
     * ==========================================================
     * Request Configuration
     * ==========================================================
     * Centralized configuration controlling application behavior
     * for the lifetime of a single request.
     */
    req.config = {

        /**
         * ------------------------------------------------------
         * Utility & Database Bindings
         * ------------------------------------------------------
         */

        // Attach common utility helpers to \`req.util\`
        bindUtil: false,

        // Attach database helpers: req.getConnection(), req.getConnectionORM(), req.closeConnection()
        bindDatabase: false,


        /**
         * ------------------------------------------------------
         * Console Logging Controls
         * ------------------------------------------------------
         */

        // Disable console.log output globally when set to true
        disableConsoleLog: false,

        // Disable console.info output globally when set to true
        disableConsoleInfo: false,


        /**
         * ------------------------------------------------------
         * API Response Formatting
         * ------------------------------------------------------
         */

        // Automatically wrap responses in a standard API format
        // {
        //   error: false,
        //   code: 200,
        //   message: "Response",
        //   timestamp: <unix_timestamp>,
        //   data: {}
        // }
        autoFormatResponse: true,

        // Default HTTP status code used for handled errors
        // (used when no explicit error code is provided)
        responseErrorCode: 422,


        /**
         * ------------------------------------------------------
         * Security Headers & CORS Configuration
         * ------------------------------------------------------
         */

        // Enable or disable built-in security header handling
        enable_security_header: true,

        // Additional custom response headers
        // (applied only when security headers are enabled)
        headers: {
            "Server": "Unknown"
        },

        // Allowed CORS origins (explicit allowlist — never use '*' in production)
        allowedOrigins: [],

        // Allowed HTTP methods for CORS
        allowedMethods: 'GET, POST, PUT, DELETE, OPTIONS',

        // Whitelisted request headers accepted from clients like token etc
        allowedHeaders: [],


        /**
         * ------------------------------------------------------
         * Multilingual / Localization Configuration
         * ------------------------------------------------------
         */

        // Enable or disable multilingual support
        lang: true,

        // Determine request language dynamically
        // Falls back to English if no language is provided
        lang_var: (req) => req.getEnv('app_lng') || 'en',

        // Default application language
        lang_default: 'en',


        /**
         * ------------------------------------------------------
         * Database Error Handling
         * ------------------------------------------------------
         */

        // Generic database error message exposed to clients
        db_error_message: "MYSQL_ERROR",


        /**
         * ------------------------------------------------------
         * Authentication Whitelist
         * ------------------------------------------------------
         */

        // URLs that do NOT require token-based authentication
        whitelist_urls: new Set([
            "user/login"
        ])
    };


    /**
     * ==========================================================
     * Centralized Request / Response Logger
     * ==========================================================
     * Logs execution time, request metadata, request payload,
     * response data, and error information.
     */
    req.response_logger = (req, err, res) => {

        // Calculate total request execution duration
        const execution_duration =
            req.end_timestamp.getTime() - req.begin_timestamp.getTime();

        // Choose console color based on performance threshold
        // Green  : < 250ms
        // Yellow : 250 - 500ms
        // Red    : > 500ms
        const colour =
            execution_duration > 500 ? 31 :
            (execution_duration < 250 ? 32 : 33);

        // Log request method, URL, and execution time
        console.info(
            \`\\x1b[\${colour}m%s\\x1b[0m\`,
            \`\${req.method} \${req.getEnv('req-url')} :- \` +
            \`\${Math.floor(execution_duration / 1000)}s \` +
            \`\${execution_duration % 1000}ms\`
        );

        /**
         * Build structured log object for auditing and debugging
         */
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

        const isDbError = Boolean(
            err && (
                err.isDatabaseError ||
                (typeof err.name === 'string' && err.name.includes('Sequelize')) ||
                err.sqlState ||
                typeof err.errno === 'number'
            )
        );
        if (isDbError) {
            console.log('mysql_errors', {
                ...log,
                name: err.name,
                code: err.code,
                errno: err.errno,
                sqlState: err.sqlState,
                message: err.message,
                stack: err.stack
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
module.exports = {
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
        pool: { min: 2, max: 20, idle: 30000, acquire: 30000, evict: 1000 },
        logging: mysql_log
    }
};

/** === MySQL Logger === */
function mysql_log(_sql, benchmark) {
    // Log timing only by default to avoid leaking inline query parameters / PII
    if (process.env.NODE_ENV !== 'production') {
        console.log('sql_ms', benchmark);
    }
}`;

const hi = `module.exports = {
    API_NOT_FOUND: \`ए पी आई "?" नहीं मिला।\`,
    MYSQL_ERROR: \`हमें कुछ तकनीकी कठिनाइयों का सामना करना पड़ रहा है, कृपया बाद में प्रयास करें।\`,
    UNAUTHORIZED: \`अनाधिकृत उपयोग।\`,
    APP_WORKING: \`काम कर रहा है...\`,
}`;

const en = `module.exports = {
    API_NOT_FOUND: \`API "?" not found.\`,
    MYSQL_ERROR: \`We are facing some technical difficulties, Please try later.\`,
    UNAUTHORIZED: \`Unauthorized access.\`,
    APP_WORKING: \`Working...\`,
}`;

const routes = `const routes = require('express').Router();
const util = require("../helpers");
const authenticate = require("../helpers/authenticate");

/** 
 * Construct path to Route actions.
 * 
 * routes.<get|post|put|delete>('<Url path>',...<Middlewares>, <action>);
 * 
 */

routes.all("/", (req, res, next) => {
    res.json({
        message: "APP_WORKING"
    });
});

routes.use(authenticate());

routes.all("/thread", async (req, res, next) => {
    const tresp = await util.execNewThreadSync(req);
    res.json(tresp);
});

module.exports = routes;`;

const authenticate = `const normalizeUrl = (value) => String(value || '').replace(/^\\/+|\\/+$/g, '').toLowerCase();

const isWhitelisted = (whitelist, reqUrl) => {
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

module.exports = (options = {}) => {
    return async function (req, res, next) {
        try {
            if (req.method === 'OPTIONS') return next();
            req.auth = null;
            const req_url = req.getEnv('url');
            const auth_check = !isWhitelisted(req.config?.whitelist_urls, req_url);
            if (auth_check) {
                const authHeader = String(req.getEnv('Authorization') || '');
                const match = authHeader.match(/^Bearer\\s+(.+)$/i);
                const token = match ? match[1].trim() : '';
                if (!token) {
                    const err = new Error('UNAUTHORIZED');
                    err.statusCode = 401;
                    throw err;
                }
                /** Write your authentication logic here (verify token and populate req.auth). */
                const err = new Error('Authentication middleware is not configured.');
                err.statusCode = 501;
                throw err;
            }
            next();
        } catch (error) {
            if (error?.statusCode !== 501) {
                req.forceLogin = true;
            }
            next(error);
        }
    };
};`;

const helpers = `const util = require("@krvinay/express_api/util");
const threads = require("@krvinay/express_api/threads");

class commonFunctions extends util {

    /**
     * 
     * @param {Request} req Express Request 
     * @param {String} activity Activity file name
     * @param {String} execFunction Function name defined on Activity class
     * @param {Object} payload payload to be passed over function
     * @param {Function} callback callback function containing error and response as parameter.
     */
    static execNewThread(req, activity = 'index', execFunction = 'main', payload = {}, callback) {
        // Do not forward sensitive auth/cookie headers to background workers by default
        const safeHeaders = { ...req.headers };
        delete safeHeaders.authorization;
        delete safeHeaders.cookie;
        threads(activity, execFunction, payload, safeHeaders, (err, resp) => {
            callback(err, resp);
        });
    }

    /**
     * 
     * @param {Request} req Express Request 
     * @param {String} activity Activity file name
     * @param {String} execFunction Function name defined on Activity class
     * @param {Object} payload payload to be passed over function
     * @return response object after executing the provided function.
     * @throws Error Object on error event.
     */
    static async execNewThreadSync(req, activity = 'index', execFunction = 'main', payload = {}) {
        return new Promise((resolve, reject) => {
            commonFunctions.execNewThread(req, activity, execFunction, payload, (err, data) => {
                if (err) { reject(err); } else { resolve(data); }
            });
        });
    }

    /**
     * Gets an environment variable from available sources, and provides emulation
     * for unsupported or inconsistent environment variables.
     * Also exposes some additional custom environment information.
     *
     * @param {Request Object} req Node Express request object.
     * @param {string} key Environment variable name.
     * @return {string} Environment variable setting.
     */
    static env(req, key) {
        return req.getEnv(key) || '';
    }

    /** Define your non database common function here */
}
module.exports = commonFunctions; 
`;

const activities = `class Activities {

    static async main(req, payload) {
        try {
            return { message: "Response from thread", ...payload };
        } catch (err) {
            console.log(err);
            throw err;
        }
    }

}

module.exports = Activities;`;

const models = `const mysql = require("@krvinay/express_api/mysql");
/**
 * Return Mysql connection for default databasee configuration present in appConfig.js.
 * This will allow you to execute raw sqls.
 * for detailed document see: https://www.npmjs.com/package/@krvinay/mysql
 */
module.exports = mysql.getConnection();

// Or connect with ad-hoc credentials instead of a configured db name
// (same shape as src/config/database.js; connection is cached per credentials):
// module.exports = mysql.getConnection({ host, username, password, database });

/**
 * Return Sequelize models for default database configuration present in appConfig.js.
 * This will allow you to execute raw sqls as well as Sequelize ORM.
 * for detailed document see: https://sequelize.org
 */
// module.exports = mysql.getConnectionORM('default');`;

const server = `require("dotenv").config({ quiet: true });
const http = require("http");
const express = require("express");
const { json, urlencoded } = express;
const server = express();
const PORT = Number(process.env.PORT) || 8080;

server.use(json({ limit: '1mb' }));
server.use(urlencoded({ limit: '1mb', extended: true }));
server.use(require("@krvinay/express_api"));

const httpServer = http.createServer(server);

let isShuttingDown = false;
async function shutdown(signal) {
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

httpServer.on('error', (err) => {
    console.error(\`HTTP server error: \${err.message}\`);
    process.exit(1);
});

httpServer.listen(PORT, () => console.info(\`Server running on http://127.0.0.1:\${PORT}\`));

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));`;

const readme = `# API Development Guide

Welcome to your Express API Microservice! This guide will help you start building APIs quickly and efficiently.

## Quick Start

Your project is now set up with a complete API structure. Start the development server:
\`\`\`sh
node server.js
\`\`\`

Your API will be available at \`http://localhost:8080\` (or your configured PORT).

## Project Structure Overview

\`\`\`
src/
|---- activities/      # Background tasks and threaded operations
|---- config/          # Application configuration
|---- helpers/         # Utility functions
|---- lang/            # Multi-language support
|---- logs/            # Application logs
|---- models/          # Database models and connections
|---- routes/          # API endpoints
\`\`\`

## Usage

1. **Adding Routes** - Define your endpoints in \`src/routes/index.js\`
2. **Creating Models** - Add database models in \`src/models/\`
3. **Writing Helpers** - Create utility functions in \`src/helpers/\`
4. **Configuring Languages** - Add translations in \`src/lang/\`
5. **Implementing Threads** - Add background tasks in \`src/activities/\`
6. **Logging** - Logs are generated in \`src/logs/\`


## AI Agent Guide

This project includes \`AGENT.md\` — a built-in guide instructing AI coding agents how to write APIs using this package's exact v3.0.0 patterns, conventions, and security rules.

Place or reference \`AGENT.md\` in your coding agent's project-context config so it automatically follows conventions like \`req.data\` usage, \`next(err)\` error handling, response envelope format, i18n key patterns, thread/activity structure, and database access patterns without needing explicit prompting.

## Additional Resources

- [Express Documentation](https://expressjs.com/)
- [Sequelize Documentation](https://sequelize.org/)
- [MySQL2 Documentation](https://github.com/sidorares/node-mysql2)

## Need Help?

- Check the logs in \`src/logs/\` directory
- Review the configuration in \`src/config/appConfig.js\`
- Ensure database credentials are correct in \`.env\`
- Verify all dependencies are installed: \`npm install\`

---

**Happy Coding!**

Start building amazing APIs with your Express Microservice framework.
`;

const favicon = `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="256" height="128" viewBox="0 0 256 128"><text x="49%" y="59%" text-anchor="middle" dominant-baseline="middle" fill="#0A0" style="font-size:120px;font-weight:800;font-family:sans-serif;" >KEA</text></svg>`;

const gitignore = `# User specific & automatically generated files #
#################################################
node_modules
package-lock.json
.env
.env.*
*/logs/*.*
*/logs/*/*.*
*.mo
*.old
*.pdf
*.xls
*.xlsx
*.zip
ecosystem.config.js
# IDE and editor specific files #
#################################
/nbproject
.idea
.vscode
/.project
/.buildpath
/.settings/

# OS generated files #
######################
.DS_Store
.DS_Store?
._*
.Spotlight-V100
.Trashes
Icon?
ehthumbs.db
Thumbs.db
`;

module.exports = { appConfig, database, hi, en, routes, helpers, authenticate, activities, models, server, readme, favicon, gitignore };
