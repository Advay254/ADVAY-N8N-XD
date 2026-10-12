'use strict';

// Error responses. Nothing that reaches a client may contain an internal
// message, a file path or a stack trace. Details go to the server log only.

const log = require('./log');

// Fixed, safe wording for failures that come back from WhatsApp (Baileys wraps
// them as Boom errors that carry an HTTP-like status code).
const UPSTREAM_MESSAGES = {
  400: 'WhatsApp rejected the request.',
  401: 'WhatsApp is not authorized for this action.',
  403: 'WhatsApp does not allow this action.',
  404: 'Not found on WhatsApp.',
  408: 'WhatsApp did not respond in time. Try again.',
  429: 'WhatsApp is rate limiting this request. Slow down and retry later.',
  500: 'WhatsApp could not complete the request.',
  503: 'WhatsApp is temporarily unavailable. Try again.',
};

function fail(res, err, context) {
  // Ban protection rejections say which rule applied and when to retry.
  if (err && err.safety && Number.isInteger(err.statusCode)) {
    const body = { success: false, error: err.message, rule: err.rule, ...(err.details || {}) };
    if (err.retryAfterMs > 0) {
      const sec = Math.max(1, Math.ceil(err.retryAfterMs / 1000));
      res.setHeader('Retry-After', String(sec));
      body.retryAfterSeconds = sec;
    }
    return res.status(err.statusCode).json(body);
  }
  if (err && err.expose && Number.isInteger(err.statusCode)) {
    return res.status(err.statusCode).json({ success: false, error: err.message });
  }

  log.warn(`${context || 'Request'} failed`, {
    code: err && err.code,
    message: err && err.message,
  });

  const upstream = err && err.output && err.output.statusCode;
  if (Number.isInteger(upstream) && UPSTREAM_MESSAGES[upstream]) {
    const status = upstream === 429 ? 429 : 502;
    return res.status(status).json({ success: false, error: UPSTREAM_MESSAGES[upstream] });
  }
  return res.status(500).json({ success: false, error: 'The request could not be completed.' });
}

// Wraps an async route so a thrown error always goes through fail().
function route(context, handler) {
  return async (req, res, next) => {
    try { await handler(req, res, next); }
    catch (err) { fail(res, err, context); }
  };
}

module.exports = { fail, route };
