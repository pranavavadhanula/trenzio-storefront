import { createHash, timingSafeEqual } from 'node:crypto';
import pg from 'pg';

const expectedEndpoint = 'ep-crimson-bar-bixrdijb';

function authorized(req, secret) {
  if (typeof secret !== 'string' || secret.length < 32) return false;
  const header = req.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const digest = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(header.slice(7).trim()), digest(secret));
}

function matchesEndpoint(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const labels = host.split('.');
    return (!url.port || url.port === '5432') && !url.hash
      && [...url.searchParams.keys()].every((key) => key === 'sslmode' || key === 'channel_binding')
      && ['postgres:', 'postgresql:'].includes(url.protocol)
      && host.endsWith('.neon.tech')
      && [expectedEndpoint, expectedEndpoint + '-pooler'].includes(labels[0]);
  } catch {
    return false;
  }
}

export async function handlePreviewDatabaseDiagnostic(req, res, {
  env = process.env,
  makeClient = (options) => new pg.Client(options),
} = {}) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Content-Type', 'application/json');
  const reply = (status, data) => {
    res.statusCode = status;
    res.end(JSON.stringify(data));
  };
  const empty = { endpointMatches: false, database: null, role: null, identityVerified: false };
  if (env.VERCEL_ENV !== 'preview' || req.method !== 'POST') return reply(404, empty);
  if (!authorized(req, env.CRON_SECRET)) return reply(401, empty);

  const url = env.PREVIEW_DATABASE_URL;
  const endpointMatches = typeof url === 'string' && matchesEndpoint(url);
  if (!endpointMatches) return reply(503, empty);

  let client;
  try {
    client = makeClient({
      // Drop URL options so they cannot override the checked hostname or TLS settings.
      connectionString: (() => { const parsed = new URL(url); parsed.search = ''; return parsed.toString(); })(),
      ssl: { rejectUnauthorized: true },
      connectionTimeoutMillis: 5000,
      statement_timeout: 5000,
      query_timeout: 6000,
    });
    await client.connect();
    const result = await client.query('SELECT current_database(), current_user');
    const database = result.rows?.[0]?.current_database;
    const role = result.rows?.[0]?.current_user;
    if (typeof database !== 'string' || !/^[A-Za-z0-9_$-]{1,63}$/.test(database)
      || typeof role !== 'string' || !/^[A-Za-z0-9_$-]{1,63}$/.test(role)) {
      return reply(503, { ...empty, endpointMatches });
    }
    return reply(200, { endpointMatches, database, role, identityVerified: true });
  } catch {
    return reply(503, { ...empty, endpointMatches });
  } finally {
    if (client) await client.end().catch(() => {});
  }
}
