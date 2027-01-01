'use strict';

const _get_ipv4 = (mixed) => {
    let ipv4 = '';
    for (const v of (mixed || '').replace(/,/g, ':').split(':')) {
        const ip = (v || '').trim().split('.');
        if (ip.length === 4) {
            let f = true;
            ip.forEach((i) => {
                if (!/^\d{1,3}$/.test(i) || Number(i) < 0 || Number(i) > 255) { f = false; }
            });
            if (f) { ipv4 = v.trim(); }
        }
        if (ipv4.length > 0) { break; }
    }
    return ipv4;
};

module.exports = (req) => {
    /**
     * Gets request-level environment metadata or HTTP header value.
     */
    req.getEnv = (key) => {
        if (typeof key !== 'string') {
            return '';
        }
        key = key.toLowerCase();
        if (key === 'host') {
            return req.get(key) || (req.socket ? `localhost:${req.socket.localPort}` : '');
        }
        if (key === 'https') {
            return req.secure;
        }
        if (key === 'remote-addr') {
            // Only trust proxy-forwarded headers when Express `trust proxy` is enabled
            const trustProxy = req.app && typeof req.app.get === 'function' ? req.app.get('trust proxy') : false;
            const rawAddr = trustProxy
                ? (req.ip || req.socket?.remoteAddress || req.connection?.remoteAddress || '')
                : (req.socket?.remoteAddress || req.connection?.remoteAddress || '');
            return _get_ipv4(rawAddr) || rawAddr;
        }
        if (key === 'protocol') {
            return req.protocol;
        }
        if (key === 'uri') {
            return req.originalUrl;
        }
        if (key === 'url') {
            return (req.originalUrl.split('?')[0]).substr(1);
        }
        if (key === 'base-url') {
            return req.protocol + '://' + req.getEnv('host');
        }
        if (key === 'full-url' || key === 'req-url') {
            return req.protocol + '://' + req.getEnv('host') + req.originalUrl;
        }
        return req.get(key) || '';
    };
};
