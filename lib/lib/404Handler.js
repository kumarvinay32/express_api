'use strict';

class NotFoundError extends Error {
    constructor(message) {
        super(message);
        this.name = this.constructor.name;
        Error.captureStackTrace(this, this.constructor);
    }
}

module.exports = (req, res, next) => {
    const requestPath = req.path || (req.originalUrl ? req.originalUrl.split('?')[0] : '/');
    let API_NOT_FOUND = `API '${requestPath}' not found.`;
    if (Object.hasOwnProperty.call(req, 'app_lang') && req.app_lang && req._lng_messages && Object.hasOwnProperty.call(req._lng_messages, 'API_NOT_FOUND')) {
        API_NOT_FOUND = req.formatMessage('API_NOT_FOUND', requestPath);
    }
    res._err_obj = new NotFoundError(API_NOT_FOUND);
    res.json({
        error: true,
        message: res._err_obj.message,
        code: 404
    });
};