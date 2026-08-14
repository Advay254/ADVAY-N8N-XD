'use strict';

// [PATCH] Postgres-backed replacement for Baileys' file-based
// useMultiFileAuthState(), used only when DATABASE_URL is set. Mirrors the
// same { state, saveCreds } shape so connection.js can swap it in with a
// single conditional and nothing else downstream needs to change.
//
// [PATCH] Multi-session: every query is now scoped by sessionName, so each
// named session's Baileys credentials live fully isolated from every other
// session's, even though they all share the one wa_auth_state table.

const { initAuthCreds, BufferJSON, proto } = require('@whiskeysockets/baileys');

async function readData(pool, sessionName, key) {
  const res = await pool.query('SELECT value FROM wa_auth_state WHERE session_name = $1 AND key = $2', [sessionName, key]);
  if (!res.rows.length) return null;
  // Round-trip through BufferJSON's reviver so Buffers stored as JSON come
  // back as real Buffer instances, exactly like the file-based store does.
  return JSON.parse(JSON.stringify(res.rows[0].value), BufferJSON.reviver);
}

async function writeData(pool, sessionName, key, value) {
  const json = JSON.parse(JSON.stringify(value, BufferJSON.replacer));
  await pool.query(
    `INSERT INTO wa_auth_state (session_name, key, value, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (session_name, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [sessionName, key, json],
  );
}

async function removeData(pool, sessionName, key) {
  await pool.query('DELETE FROM wa_auth_state WHERE session_name = $1 AND key = $2', [sessionName, key]);
}

async function usePostgresAuthState(pool, sessionName = 'default') {
  const creds = (await readData(pool, sessionName, 'creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(ids.map(async (id) => {
            let value = await readData(pool, sessionName, `${type}-${id}`);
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
              tasks.push(value ? writeData(pool, sessionName, key, value) : removeData(pool, sessionName, key));
            }
          }
          await Promise.all(tasks);
        },
      },
    },
    saveCreds: async () => { await writeData(pool, sessionName, 'creds', creds); },
  };
}

module.exports = { usePostgresAuthState };
