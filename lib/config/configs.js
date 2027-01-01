"use strict";

require("dotenv").config({ quiet: true, override: false });
const { join } = require("path");
const fs = require("fs");
const { resolveModuleFile, requireModule, SUPPORTED_EXTENSIONS } = require("../loader");
const { resolveRootDir, validateSrcDir } = require("../safePath");

class ConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = this.constructor.name;
        Error.captureStackTrace(this, this.constructor);
    }
}

module.exports = (req) => {
    req._root_dir = resolveRootDir(__dirname);
    req._src_dir = join(req._root_dir, validateSrcDir(process.env.SRC));
    req._conf_dir = join(req._src_dir, "config");
    req._models_dir = join(req._src_dir, "models", "datasource");
    req._routes_dir = join(req._src_dir, "routes");
    req._logs_dir = join(req._src_dir, "logs");
    req._lang_dir = join(req._src_dir, "lang");
    req._activity_dir = join(req._src_dir, "activities");
    req.NODE_ENV = process.env.NODE_ENV || "development";
    const appConfigFile = resolveModuleFile(join(req._conf_dir, "appConfig"));
    if (!appConfigFile) {
        throw new ConfigError(`Config file not found. Path:"${join(req._conf_dir, `appConfig(${SUPPORTED_EXTENSIONS.join('|')})`)}". If the project is not set up yet, run "npx express-api init" to complete the setup.`);
    }
    requireModule(appConfigFile)(req);
    if (!req.config || typeof req.config !== "object") {
        req.config = {};
    }
    if (!Object.hasOwnProperty.call(req, "response_logger") || typeof req.response_logger != "function") {
        req.response_logger = (req, err) => {
            if (err && process.env.NODE_ENV !== "production") {
                console.log(err.stack);
            }
        };
    }
    if (!Object.hasOwnProperty.call(req, "thread_response_logger") || typeof req.thread_response_logger != "function") {
        req.thread_response_logger = (req, err) => {
            if (err && process.env.NODE_ENV !== "production") {
                console.log(err.stack);
            }
        };
    }
    if (fs.existsSync(join(req._root_dir, 'favicon.ico'))) {
        req.config.loadFavicon = join(req._root_dir, 'favicon.ico');
    } else if (fs.existsSync(join(req._root_dir, 'favicon.png'))) {
        req.config.loadFavicon = join(req._root_dir, 'favicon.png');
    } else if (fs.existsSync(join(req._root_dir, 'favicon.svg'))) {
        req.config.loadFavicon = join(req._root_dir, 'favicon.svg');
    }
};
