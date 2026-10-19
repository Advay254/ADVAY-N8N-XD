'use strict';

// Encrypted, Postgres-backed replacement for Baileys' file auth state.
//
// - Credentials and Signal keys are serialised with Baileys' BufferJSON, then
//   encrypted with AES-256-GCM (see src/crypto.js) before they reach the
//   database. Each value is bound to its connection id and key name.
// - Signal key reads are one query per batch, and writes (including deletes)
//   are ONE statement per batch, not one query per key.
// - All writes for a connection go through a single ordered queue so a slow
//   write can never be overtaken by a newer one.
// - Credentials are NEVER deleted here except by wipeForPairing(), which only
//   the pairing flow in src/connection.js calls, and only for a connection
//   that is not currently linked.

const { initAuthCreds, BufferJSON, proto } = require('@whiskeysockets/baileys');
const db        = require('./pool');
const appCrypto = require('../crypto');
const log       = require('../log');

const aadFor = (connectionId, key) => `gw|auth|${connectionId}|${key}`;

function seal(connectionId, key, value) {
  return appCrypto.encrypt(JSON.stringify(value, BufferJSON.replacer), aadFor(connectionId, key));
}

function open(connectionId, key, token) {
  return JSON.parse(appCrypto.decrypt(token, aadFor(connectionId, key)), BufferJSON.reviver);
}

const UPSERT_AND_DELETE_SQL = `
  WITH removed AS (
    DELETE FROM gw_auth_state
     WHERE connection_id = $1::uuid AND key = ANY($4::text[])
  )
  INSERT INTO gw_auth_state (connection_id, key, value, updated_at)
  SELECT $1::uuid, t.k, t.v, now()
    FROM unnest($2::text[], $3::text[]) AS t(k, v)
  ON CONFLICT (connection_id, key)
  DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;

async function useEncryptedPostgresAuthState(connectionId) {
  // Ordered write queue.
  let chain = Promise.resolve();
  function enqueue(task) {
    const run = chain.then(task);
    chain = run.catch(() => {}); // a failed write must not block later ones
    return run;
  }

  async function withRetry(label, task) {
    const delays = [500, 2000];
    for (let attempt = 0; ; attempt++) {
      try { return await task(); }
      catch (err) {
        if (attempt >= delays.length) throw err;
        log.warn(`${label} failed, retrying`, { code: err && err.code, message: err && err.message });
        await new Promise(r => setTimeout(r, delays[attempt]));
      }
    }
  }

  const credsRow = await db.query(
    'SELECT value FROM gw_auth_state WHERE connection_id = $1 AND key = $2',
    [connectionId, 'creds'],
  );
  const creds = credsRow.rows.length
    ? open(connectionId, 'creds', credsRow.rows[0].value)
    : initAuthCreds();

  const saveCreds = () => enqueue(() => withRetry('Saving credentials', async () => {
    await db.query(
      `INSERT INTO gw_auth_state (connection_id, key, value, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (connection_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [connectionId, 'creds', seal(connectionId, 'creds', creds)],
    );
  })).catch(err => {
    // Reported, not thrown: Baileys fires creds.update without awaiting it.
    log.error('Credentials could not be saved to the database', { code: err && err.code, message: err && err.message });
  });

  const keys = {
    get: async (type, ids) => {
      const data = {};
      if (!ids.length) return data;
      const names = ids.map(id => `${type}-${id}`);
      const res = await db.query(
        'SELECT key, value FROM gw_auth_state WHERE connection_id = $1 AND key = ANY($2::text[])',
        [connectionId, names],
      );
      const byKey = new Map(res.rows.map(r => [r.key, r.value]));
      for (const id of ids) {
        const name = `${type}-${id}`;
        const token = byKey.get(name);
        let value = token ? open(connectionId, name, token) : null;
        if (type === 'app-state-sync-key' && value) {
          value = proto.Message.AppStateSyncKeyData.fromObject(value);
        }
        data[id] = value;
      }
      return data;
    },

    set: (data) => {
      const upKeys = [];
      const upVals = [];
      const delKeys = [];
      for (const type in data) {
        for (const id in data[type]) {
          const value = data[type][id];
          const name  = `${type}-${id}`;
          if (value) { upKeys.push(name); upVals.push(seal(connectionId, name, value)); }
          else delKeys.push(name);
        }
      }
      if (!upKeys.length && !delKeys.length) return Promise.resolve();
      return enqueue(() => withRetry('Saving Signal keys', async () => {
        await db.query(UPSERT_AND_DELETE_SQL, [connectionId, upKeys, upVals, delKeys]);
      }));
    },
  };

  return {
    state: { creds, keys },
    saveCreds,
    flush: () => chain,
  };
}

// The only function that deletes credentials. Called by the pairing flow, and
// only for a connection that is not linked.
async function wipeForPairing(connectionId) {
  await db.query('DELETE FROM gw_auth_state WHERE connection_id = $1', [connectionId]);
}

// ── Per-contact session repair (v1.5.5) ─────────────────────────────────
// Only Signal session records of the named contacts. Credentials, identity keys, pre-keys
// and every other contact are never matched: the key name must be exactly
// "session-<digits>.<device number>" for one of the given users.
const SESSION_KEY = /^session-(\d{5,20})\.(\d{1,4})$/;

async function listSessionKeys(connectionId, users) {
  const clean = Array.from(new Set((users || []).map(String).filter(u => /^\d{5,20}$/.test(u))));
  if (!clean.length) return [];
  const res = await db.query(
    'SELECT key FROM gw_auth_state WHERE connection_id = $1 AND key LIKE ANY($2::text[])',
    [connectionId, clean.map(u => `session-${u}.%`)],
  );
  return res.rows.map(r => r.key).filter(k => { const m = SESSION_KEY.exec(k); return m && clean.includes(m[1]); });
}

async function deleteSessionKeys(connectionId, names) {
  const ok = (names || []).filter(n => SESSION_KEY.test(n));
  if (!ok.length) return 0;
  const res = await db.query('DELETE FROM gw_auth_state WHERE connection_id = $1 AND key = ANY($2::text[])', [connectionId, ok]);
  return res.rowCount === undefined ? ok.length : res.rowCount;
}

module.exports = { useEncryptedPostgresAuthState, wipeForPairing, listSessionKeys, deleteSessionKeys, SESSION_KEY, UPSERT_AND_DELETE_SQL };
