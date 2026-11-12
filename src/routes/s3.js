'use strict';

// S3 storage settings (admin dashboard login only). Mounted at /settings/s3 by
// src/routes/settings.js, which already requires the admin login.
//
//   GET    /settings/s3        the saved settings (never the secret), the hard ceilings and the space used
//   PUT    /settings/s3        change settings. A blank secret keeps the saved one
//   POST   /settings/s3/test   writes, reads and deletes a small file with the given (or saved) settings
//   DELETE /settings/s3        removes the saved credentials (refused while files are stored)

const router = require('express').Router();
const { requireDb } = require('../middleware');
const { route } = require('../http');
const db  = require('../db/pool');
const V   = require('../validate');
const cfgStore = require('../s3/config');
const client   = require('../s3/client');
const objectMedia = require('../objectMedia');

objectMedia.start();

async function view() {
  const cfg = await cfgStore.get(true);
  return { success: true, config: cfgStore.publicView(cfg), limits: cfgStore.limits(), usage: await objectMedia.usage() };
}

async function storedCount() {
  const r = await db.query('SELECT COUNT(*)::int AS n FROM gw_s3_objects');
  return r.rows[0].n;
}

router.get('/', route('GET /settings/s3', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await view());
}));

router.put('/', requireDb, route('PUT /settings/s3', async (req, res) => {
  const current = await cfgStore.get(true);
  const next = cfgStore.validate(V, req.body, current);
  const was = cfgStore.normalize(current);
  // Files already stored are found again by bucket and endpoint. Moving them is not possible, so the
  // location cannot change while any are stored (a new key for the same bucket is fine).
  if (cfgStore.hasCredentials(was) && (next.bucket !== was.bucket || next.endpoint !== was.endpoint || next.region !== was.region)) {
    const n = await storedCount();
    if (n > 0) throw Object.assign(new V.ValidationError(`${n} file${n === 1 ? ' is' : 's are'} still stored in the current bucket. Switch S3 storage off and wait for them to expire before changing the bucket, endpoint or region.`), { statusCode: 409 });
  }
  await cfgStore.save(next);
  res.json(await view());
}));

let lastTest = 0;
router.post('/test', requireDb, route('POST /settings/s3/test', async (req, res) => {
  if (Date.now() - lastTest < 3000) throw Object.assign(new V.ValidationError('Wait a few seconds between tests.'), { statusCode: 429 });
  lastTest = Date.now();
  const saved = await cfgStore.get(true);
  const body = req.body && Object.keys(req.body).length ? req.body : {};
  const candidate = cfgStore.validate(V, { ...body, enabled: false }, saved);
  if (!cfgStore.hasCredentials(candidate)) throw new V.ValidationError('Fill in the bucket, access key ID, secret access key and region first.');
  try { await client.testConnection(candidate); }
  catch (err) { throw Object.assign(new V.ValidationError(err && err.expose ? err.message : 'The test failed.'), { statusCode: 400 }); }
  res.json({ success: true, message: 'Connected. A small test file was written, read back and deleted.' });
}));

router.delete('/', requireDb, route('DELETE /settings/s3', async (req, res) => {
  const n = await storedCount();
  if (n > 0) throw Object.assign(new V.ValidationError(`${n} file${n === 1 ? ' is' : 's are'} still stored. Switch S3 storage off and wait for them to expire (they are deleted automatically) before removing the credentials.`), { statusCode: 409 });
  await cfgStore.clear();
  res.json(await view());
}));

module.exports = router;
