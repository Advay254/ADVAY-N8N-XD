'use strict';

// One lease per connection, stored in gw_leases (owner id plus expiry).
//
// During a Render deploy the old and new instance run side by side. Two
// sockets on one WhatsApp account kick each other off, so an instance may only
// connect a socket while it holds that connection's lease. Leases are plain
// rows judged against the DATABASE clock (now()), so instance clocks do not
// matter, and they work through connection poolers, unlike session level
// advisory locks.

const db = require('./pool');

const LEASE_TTL_SEC = 45;

// Insert, or take over only if the row is already ours or has expired.
// Returns a row when this owner holds the lease afterwards.
const ACQUIRE_SQL = `
  INSERT INTO gw_leases (connection_id, owner_id, expires_at, updated_at)
  VALUES ($1, $2, now() + ($3::int * interval '1 second'), now())
  ON CONFLICT (connection_id) DO UPDATE
     SET owner_id = EXCLUDED.owner_id,
         expires_at = EXCLUDED.expires_at,
         updated_at = now()
   WHERE gw_leases.owner_id = EXCLUDED.owner_id
      OR gw_leases.expires_at < now()
  RETURNING owner_id`;

async function tryAcquire(connectionId, ownerId) {
  const res = await db.query(ACQUIRE_SQL, [connectionId, ownerId, LEASE_TTL_SEC]);
  return res.rows.length > 0 && res.rows[0].owner_id === ownerId;
}

// Renews every lease we hold in one statement. Returns the set of connection
// ids that are still ours.
async function renewMany(ownerId, connectionIds) {
  if (!connectionIds.length) return new Set();
  const res = await db.query(
    `UPDATE gw_leases
        SET expires_at = now() + ($3::int * interval '1 second'), updated_at = now()
      WHERE owner_id = $1 AND connection_id = ANY($2::uuid[])
      RETURNING connection_id`,
    [ownerId, connectionIds, LEASE_TTL_SEC],
  );
  return new Set(res.rows.map(r => r.connection_id));
}

async function release(connectionId, ownerId) {
  await db.query('DELETE FROM gw_leases WHERE connection_id = $1 AND owner_id = $2', [connectionId, ownerId]);
}

async function releaseAll(ownerId) {
  await db.query('DELETE FROM gw_leases WHERE owner_id = $1', [ownerId]);
}

module.exports = { tryAcquire, renewMany, release, releaseAll, LEASE_TTL_SEC, ACQUIRE_SQL };
