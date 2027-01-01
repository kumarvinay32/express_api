'use strict';

const isDatabaseError = (err) => {
    if (!err || typeof err !== 'object') {
        return false;
    }
    if (err.isDatabaseError === true) {
        return true;
    }
    if (typeof err.name === 'string' && err.name.includes('Sequelize')) {
        return true;
    }
    if (err.sqlState || (typeof err.errno === 'number' && err.errno > 0)) {
        return true;
    }
    return false;
};

module.exports = (req, res, next) => {
    req.begin_timestamp = new Date();
    const send = res.send;
    // Body takes precedence over query params so URL query strings cannot override POST fields
    req.data = { ...req.query, ...req.body };

    res.send = function (body) {
        req.end_timestamp = new Date();
        if (!req.config.autoFormatResponse || res.statusCode === 204 || res.statusCode === 304) {
            req.response_logger(req, res._err_obj, body);
            send.call(this, body);
            return;
        }
        if (body === '' || body === undefined) {
            req.response_logger(req, res._err_obj, body);
            send.call(this, body);
            return;
        }
        let resp = {
            error: false,
            code: 200,
            message: '',
            timestamp: req.end_timestamp.getTime(),
            data: {},
        };
        let response = {};
        if (typeof body === 'string') {
            try {
                response = JSON.parse(body);
            } catch {
                response = { data: body };
            }
            if (response === null || typeof response !== 'object') {
                response = { data: response };
            }
        } else if (body) {
            req.response_logger(req, res._err_obj, body);
            send.call(this, body);
            return;
        }
        if (Object.hasOwnProperty.call(response, 'error')) {
            resp.error = response.error ? true : false;
            delete response.error;
        }
        if (Object.hasOwnProperty.call(response, 'message')) {
            resp.message = response.message;
            delete response.message;
        }
        if (Object.hasOwnProperty.call(response, 'code')) {
            resp.code = response.code;
            delete response.code;
        }
        delete response.timestamp;
        if (Object.hasOwnProperty.call(response, 'forceLogin')) {
            req.forceLogin = response.forceLogin ? true : false;
            delete response.forceLogin;
        }
        if (Object.hasOwnProperty.call(response, 'data')) {
            resp.data = response.data;
            delete response.data;
        }
        if (Object.values(response).length > 0) {
            const hasData = resp.data !== null && typeof resp.data === 'object'
                ? Object.values(resp.data).length > 0
                : resp.data !== undefined;
            if (hasData) {
                resp.data = { ...response, data: resp.data };
            } else {
                resp.data = response;
            }
        }
        if (resp.error === true && req.forceLogin === true) {
            resp.forceLogin = true;
            resp.code = 403;
        }
        req.response_logger(req, res._err_obj, resp);
        if (Object.hasOwnProperty.call(req.config, 'db_error_message') && req.config.db_error_message) {
            if (isDatabaseError(res._err_obj)) {
                resp.message = req.config.db_error_message;
            }
        }
        if (Object.hasOwnProperty.call(req, 'app_lang') && req.app_lang && req._lng_messages && Object.hasOwnProperty.call(req._lng_messages, resp.message)) {
            resp.message = req._lng_messages[resp.message];
        }
        const httpStatus = (Number.isInteger(resp.code) && resp.code >= 100 && resp.code <= 599)
            ? resp.code
            : (resp.error ? 500 : 200);
        res.status(httpStatus);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        send.call(this, JSON.stringify(resp));
    };

    const redirect = res.redirect;
    res.redirect = function (...args) {
        req.end_timestamp = new Date();
        req.response_logger(req, res._err_obj, args);
        redirect.call(this, ...args);
    };
    next();
};
