'use strict';

const setting = require('../setting');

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

function checkConnection(req, res, next) {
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
