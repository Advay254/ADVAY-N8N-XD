'use strict';

// View once, per connection. Mounted at /viewonce (connection API key) and
// /sessions/:name/viewonce (dashboard login). The connection always comes from the key or the session
// name, never from the request.
//
//   GET    /viewonce/settings        { enabled, keepHours, s3Ready, limits }
//   PUT    /viewonce/settings        { enabled }
//   GET    /viewonce?kind=&limit=    the kept items, newest first (image, video or audio)
//   GET    /viewonce/:id/thumb       the thumbnail (images and videos)
//   GET    /viewonce/:id/file        the file; add ?download=1 to save it. Range requests work for video.
//   DELETE /viewonce/:id             delete one item now
//   DELETE /viewonce                 delete every item of this connection now
//
// Off for every connection until it is switched on. Files are kept in the S3 bucket (Settings, S3 storage)
// and deleted 24 hours after they were sent.
const router    = require('express').Router({ mergeParams: true });
const { route } = require('../http');
const V         = require('../validate');
const vo        = require('../viewonce');
const cfgStore  = require('../s3/config');
const { requireDb } = require('../middleware');

vo.start();

// s3Ready: S3 storage is switched on and complete, so new view once files can be kept.
async function settings(connId) {
  let s3Ready = false;
  try { s3Ready = !!cfgStore.isUsable(await cfgStore.get()); } catch { /* settings not readable yet */ }
  return { success: true, enabled: vo.isOn(connId), keepHours: vo.KEEP_MS / 3600000, s3Ready, limits: { maxFileMb: vo.MAX_BYTES / 1048576, maxItems: vo.MAX_ITEMS } };
}

router.get('/settings', route('GET /viewonce/settings', async (req, res) => {
  await vo.loadCfg(true);
  res.set('Cache-Control', 'no-store');
  res.json(await settings(req.connId));
}));

router.put('/settings', requireDb, route('PUT /viewonce/settings', async (req, res) => {
  const enabled = V.bool(req.body && req.body.enabled, 'enabled');
  await vo.setEnabled(req.connId, enabled);
  res.json(await settings(req.connId));
}));

router.get('/', requireDb, route('GET /viewonce', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, items: await vo.list(req.connId, { kind: req.query.kind, limit: req.query.limit }) });
}));

router.delete('/', requireDb, route('DELETE /viewonce', async (req, res) => {
  res.json({ success: true, deleted: await vo.removeAll(req.connId) });
}));

const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
};
const notFound = (res) => res.status(404).json({ success: false, error: 'This item does not exist or has expired and was deleted.' });

router.get('/:id/thumb', requireDb, route('GET /viewonce/:id/thumb', async (req, res) => {
  const row = await vo.getRow(req.connId, req.params.id);
  let t = null;
  try { t = row && vo.thumb(row); } catch { t = null; }
  if (!t) return notFound(res);
  res.set({ ...HEADERS, 'Content-Type': 'image/jpeg', 'Content-Length': String(t.length) });
  res.end(t);
}));

router.get('/:id/file', requireDb, route('GET /viewonce/:id/file', async (req, res) => {
  const row = await vo.getRow(req.connId, req.params.id);
  if (!row) return notFound(res);
  let buf;
  try { buf = await vo.file(row); } catch { return res.status(410).json({ success: false, error: 'The stored file is no longer available.' }); }
  const type = vo.SAFE_TYPES.has(row.mimetype) ? row.mimetype : 'application/octet-stream';
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac' }[type] || 'bin';
  const dl = req.query.download === '1';
  res.set({ ...HEADERS, 'Content-Type': type, 'Accept-Ranges': 'bytes',
    'Content-Disposition': `${dl ? 'attachment' : 'inline'}; filename="viewonce-${row.id.slice(0, 8)}.${ext}"` });
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (m && (m[1] || m[2])) {
    let start = m[1] === '' ? buf.length - Number(m[2]) : Number(m[1]);
    let end = m[1] === '' || m[2] === '' ? buf.length - 1 : Number(m[2]);
    end = Math.min(end, buf.length - 1);
    if (!Number.isFinite(start) || start < 0 || start > end) { res.set('Content-Range', `bytes */${buf.length}`); return res.status(416).end(); }
    res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${buf.length}`, 'Content-Length': String(end - start + 1) });
    return res.end(buf.subarray(start, end + 1));
  }
  res.set('Content-Length', String(buf.length));
  res.end(buf);
}));

router.delete('/:id', requireDb, route('DELETE /viewonce/:id', async (req, res) => {
  if (!(await vo.remove(req.connId, req.params.id))) return notFound(res);
  res.json({ success: true });
}));

module.exports = router;
