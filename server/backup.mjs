/**
 * Database snapshots and exports for TREVORI.
 *
 * Snapshots are stored inside Postgres in the `backups` table (newest 14 are
 * kept). For off-site disaster recovery, pair this with the scheduled
 * pg_dump workflow in .github/workflows/db-backup.yml or your provider's
 * point-in-time restore.
 */
import crypto from 'node:crypto';
import { ensureSchema, query } from './db.mjs';

const KEEP_SNAPSHOTS = 14;

export async function createBackup({ label } = {}) {
  await ensureSchema();

  const users = (
    await query(
      `SELECT id, name, email, phone, password_hash, tier, credits_inr, points,
              auth_provider, picture, joined_label, created_at
       FROM users ORDER BY created_at`
    )
  ).rows;

  const orders = (await query('SELECT * FROM orders ORDER BY created_at')).rows;

  const sessions = (
    await query(
      `SELECT id, user_id, role, email, expires_at, created_at
       FROM sessions WHERE expires_at > now() ORDER BY created_at`
    )
  ).rows;

  const payload = {
    version: 1,
    createdAt: new Date().toISOString(),
    counts: { users: users.length, orders: orders.length, sessions: sessions.length },
    data: { users, orders, sessions },
  };

  const id = `bkp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const serialized = JSON.stringify(payload);
  const sizeBytes = Buffer.byteLength(serialized);

  await query(
    `INSERT INTO backups (id, label, payload, size_bytes) VALUES ($1, $2, $3, $4)`,
    [id, label ? String(label).slice(0, 120) : null, serialized, sizeBytes]
  );

  await query(
    `DELETE FROM backups
     WHERE id IN (SELECT id FROM backups ORDER BY created_at DESC OFFSET $1)`,
    [KEEP_SNAPSHOTS]
  );

  return { id, createdAt: payload.createdAt, counts: payload.counts, sizeBytes };
}

export async function listBackups() {
  await ensureSchema();

  const { rows } = await query(
    `SELECT id, label, size_bytes, created_at, payload -> 'counts' AS counts
     FROM backups ORDER BY created_at DESC LIMIT 30`
  );

  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
    counts: row.counts,
  }));
}

export async function getBackup(id) {
  await ensureSchema();
  const { rows } = await query('SELECT * FROM backups WHERE id = $1', [id]);
  if (!rows[0]) return null;
  return {
    id: rows[0].id,
    label: rows[0].label,
    createdAt: rows[0].created_at,
    payload: rows[0].payload,
  };
}

/**
 * Human-readable export. Password hashes are deliberately omitted so the file
 * can be stored or shared without exposing credentials.
 */
export async function exportStoreData() {
  await ensureSchema();

  const users = (
    await query(
      `SELECT id, name, email, phone, tier, credits_inr, points, auth_provider,
              joined_label, created_at
       FROM users ORDER BY created_at`
    )
  ).rows;

  const orders = (await query('SELECT * FROM orders ORDER BY created_at')).rows;

  return {
    exportedAt: new Date().toISOString(),
    counts: { users: users.length, orders: orders.length },
    users,
    orders,
  };
}
