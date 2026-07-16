'use strict';

// [PATCH] New file — Postgres-backed replacement for Baileys' file-based
// useMultiFileAuthState(), used only when DATABASE_URL is set. Mirrors the
// same { state, saveCreds } shape so connection.js can swap it in with a
// single conditional and nothing else downstream needs to change.

const { initAuthCreds, BufferJSON, proto } = require('@whiskeysockets/baileys');

async function readData(pool, key) {
  const res = await pool.query('SELECT value FROM wa_auth_state WHERE key = $1', [key]);
  if (!res.rows.length) return null;
  // Round-trip through BufferJSON's reviver so Buffers stored as JSON come
  // back as real Buffer instances, exactly like the file-based store does.
  return JSON.parse(JSON.stringify(res.rows[0].value), BufferJSON.reviver);
}

async function writeData(pool, key, value) {
  const json = JSON.parse(JSON.stringify(value, BufferJSON.replacer));
  await pool.query(
    `INSERT INTO wa_auth_state (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, json],
  );
}

async function removeData(pool, key) {
  await pool.query('DELETE FROM wa_auth_state WHERE key = $1', [key]);
}

async function usePostgresAuthState(pool) {
  const creds = (await readData(pool, 'creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(ids.map(async (id) => {
            let value = await readData(pool, `${type}-${id}`);
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            data[id] = value;
          }));
          return data;
        },
        set: async (data) => {
          const tasks = [];
          for (const type in data) {
            for (const id in data[type]) {
              const value = data[type][id];
              const key   = `${type}-${id}`;
              tasks.push(value ? writeData(pool, key, value) : removeData(pool, key));
            }
          }
          await Promise.all(tasks);
        },
      },
    },
    saveCreds: async () => { await writeData(pool, 'creds', creds); },
  };
}

module.exports = { usePostgresAuthState };
