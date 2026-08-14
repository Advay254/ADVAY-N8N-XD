'use strict';

const setting = require('../setting');
const { hasValidAdminSession } = require('./adminAuth'); // [PATCH]

function authMiddleware(req, res, next) {
  if (setting.API_KEY === 'changeme') {
    console.warn('⚠️  API_KEY is still "changeme". Set a secure key in your env vars.');
  }
  const provided = req.headers['x-api-key'] || req.query.api_key;
  if (!provided || provided !== setting.API_KEY) {
    return res.status(401).json({ success: false, error: 'Unauthorized — provide a valid X-API-Key header.' });
  }
  next();
}

// [PATCH] Accepts EITHER the existing X-API-Key header (unchanged, for n8n
// and other API callers) OR a valid admin dashboard session cookie (for
// the browser dashboard, which never needs to know the API_KEY at all).
function requireAdminOrApiKey(req, res, next) {
  const provided = req.headers['x-api-key'] || req.query.api_key;
  if (provided && provided === setting.API_KEY) return next();
  if (hasValidAdminSession(req)) return next();
  return res.status(401).json({ success: false, error: 'Unauthorized — sign in or provide a valid X-API-Key header.' });
}

// [PATCH] Browser-navigation guard for the admin dashboard HTML page
// itself — redirects to /login instead of returning bare JSON, since this
// is a page load, not an API call.
function requireAdminPage(req, res, next) {
  if (hasValidAdminSession(req)) return next();
  return res.redirect('/login');
}

// [PATCH] Resolves req.sessionName from the :name route param when mounted
// at /sessions/:name/..., defaulting to 'default' for the existing
// unscoped mount points (e.g. plain /send, /chats). Must run before
// checkConnection (and before route handlers that read req.sessionName)
// on any router mounted both ways.
function resolveSession(req, res, next) {
  req.sessionName = req.params.name || 'default';
  next();
}

function checkConnection(req, res, next) {
  const { getConnectionStatus } = require('./connection');
  const { status } = getConnectionStatus(req.sessionName || 'default');
  if (status !== 'connected') {
    return res.status(503).json({
      success: false,
      error:   `WhatsApp not connected. Current status: "${status}".`,
      status,
    });
  }
  next();
}

module.exports = { authMiddleware, requireAdminOrApiKey, requireAdminPage, checkConnection, resolveSession };
