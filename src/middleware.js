'use strict';

const setting = require('../setting');

/**
 * API key authentication.
 * Reads X-API-Key from request headers (or ?api_key= query param as fallback).
 * Returns 401 if the key is missing or does not match setting.API_KEY.
 */
function authMiddleware(req, res, next) {
  // Warn loudly in console if still using the default key
  if (setting.API_KEY === 'changeme') {
    console.warn('⚠️  API_KEY is set to the default "changeme". Set a secure key in your env.');
  }

  const provided = req.headers['x-api-key'] || req.query.api_key;

  if (!provided || provided !== setting.API_KEY) {
    return res.status(401).json({
      success: false,
      error:   'Unauthorized — provide a valid X-API-Key header.',
    });
  }

  next();
}

/**
 * WhatsApp connection guard.
 * Returns 503 if the Baileys socket is not in the 'connected' state.
 * Apply after authMiddleware on routes that require an active WA session.
 */
function checkConnection(req, res, next) {
  // Lazy-require to avoid circular dependency at module load time
  const { getConnectionStatus } = require('./connection');
  const { status } = getConnectionStatus();

  if (status !== 'connected') {
    return res.status(503).json({
      success: false,
      error:   `WhatsApp not connected. Current status: "${status}".`,
      status,
    });
  }

  next();
}

module.exports = { authMiddleware, checkConnection };
