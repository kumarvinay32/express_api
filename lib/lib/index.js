"use strict";

const path = require("path");
const system = require("express")();
const configs = require("../config");
const getEnv = require("./getEnv");
const favicon = require("./favicon");
const { loadModule } = require("../loader");
const wrapAsyncErrors = require("./asyncHandler");

const cloneConfig = (cfg) => {
    if (!cfg || typeof cfg !== "object") {
        return {};
    }
    const copy = { ...cfg };
    delete copy.databases;
    if (copy.headers && typeof copy.headers === "object" && !Array.isArray(copy.headers)) {
        copy.headers = { ...copy.headers };
    }
    if (Array.isArray(copy.allowedOrigins)) {
        copy.allowedOrigins = [...copy.allowedOrigins];
    }
    if (Array.isArray(copy.allowedMethods)) {
        copy.allowedMethods = [...copy.allowedMethods];
    }
    if (Array.isArray(copy.allowedHeaders)) {
        copy.allowedHeaders = [...copy.allowedHeaders];
    }
    if (copy.whitelist_urls instanceof Set) {
        copy.whitelist_urls = new Set(copy.whitelist_urls);
    } else if (Array.isArray(copy.whitelist_urls)) {
        copy.whitelist_urls = [...copy.whitelist_urls];
    }
    return copy;
};

system.use((req, res, next) => {
    Object.assign(req, configs);
    req.config = cloneConfig(configs.config);
    getEnv(req);
    require("./languageHandler")(req);
    next();
});

if (configs.config && configs.config.enable_security_header) {
    system.use(require("./securityHandler"));
}
system.use(require("./requestHandler"));
if (configs.config && configs.config.loadFavicon) {
    system.use(favicon(configs.config.loadFavicon));
}
system.use(wrapAsyncErrors(loadModule(path.join(configs._routes_dir, "index"))));
system.use(require("./404Handler"));
system.use(require("./errorHandler"));

module.exports = system;
