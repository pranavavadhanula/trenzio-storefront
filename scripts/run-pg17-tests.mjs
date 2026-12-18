#!/usr/bin/env node
/**
 * Runs PostgreSQL 17 payment schema and persistence integration tests against
 * an isolated, disposable local PostgreSQL 17 cluster, tearing it down on exit.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';

const allowMissing = process.argv.includes('--allow-missing');

function findPg17BinDir() {
  const candidates = [
    process.env.PG17_BIN_DIR,
    '/opt/homebrew/opt/postgresql@17/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/local/opt/postgresql@17/bin',
  ].filter(Boolean);

  for (const dir of candidates) {
    const postgresBin = join(dir, 'postgres');
    const initdbBin = join(dir, 'initdb');
    if (existsSync(postgresBin) && existsSync(initdbBin)) {
      const ver = spawnSync(postgresBin, ['--version'], { encoding: 'utf8' });
      if (ver.status === 0 && /\b17\./.test(ver.stdout || '')) {
        return dir;
      }
    }
  }

  const probe = spawnSync('postgres', ['--version'], { encoding: 'utf8' });
  if (probe.status === 0 && /\b17\./.test(probe.stdout || '')) {
    const which = spawnSync('which', ['postgres'], { encoding: 'utf8' });
    if (which.status === 0 && which.stdout.trim()) {
      return join(which.stdout.trim(), '..');
    }
  }
  return '';
}

function getEphemeralPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => {
        if (!port || port <= 1024 || port === 5432) {
          reject(new Error('Failed to bind an ephemeral non-default loopback port.'));
          return;
        }
        resolve(port);
      });
    });
  });
}

function runCommand(cmd, args, { env = process.env, quiet = false } = {}) {
  const res = spawnSync(cmd, args, {
    env,
    stdio: quiet ? 'pipe' : 'inherit',
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    const detail = quiet && res.stderr ? `\n${res.stderr}` : '';
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}${detail}`);
  }
}

async function main() {
  const pgBinDir = findPg17BinDir();
  if (!pgBinDir) {
    if (allowMissing) {
      console.log('PostgreSQL 17 binaries not found; skipping disposable PG17 integration suite.');
      return;
    }
    throw new Error('PostgreSQL 17 binaries (initdb/postgres/pg_ctl) are required for test:pg.');
  }

  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    if (allowMissing) {
      console.log('Running as root disables PostgreSQL initdb; skipping disposable PG17 suite.');
      return;
    }
    throw new Error('PostgreSQL 17 initdb cannot run as root.');
  }

  const tmpRoot = existsSync('/private/tmp') ? realpathSync('/private/tmp') : realpathSync('/tmp');
  const baseDir = mkdtempSync(join(tmpRoot, 'trevori-pg17-'));
  const dataDir = join(baseDir, 'data');
  const sockDir = join(baseDir, 'sock');
  const logFile = join(baseDir, 'postgres.log');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  chmodSync(dataDir, 0o700);
  mkdirSync(sockDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(baseDir, 'trevori-test-owner'), 'trevori-financial-disposable');

  const pgCtl = join(pgBinDir, 'pg_ctl');
  const initDb = join(pgBinDir, 'initdb');
  const createdb = join(pgBinDir, 'createdb');
  const dropdb = join(pgBinDir, 'dropdb');

  let started = false;
  const cleanup = () => {
    if (started && existsSync(join(dataDir, 'postmaster.pid'))) {
      spawnSync(pgCtl, ['-D', dataDir, '-m', 'fast', 'stop'], { stdio: 'ignore' });
      started = false;
    }
    rmSync(baseDir, { recursive: true, force: true });
  };

  process.on('SIGINT', () => { cleanup(); process.exit(130); });
  process.on('SIGTERM', () => { cleanup(); process.exit(143); });

  try {
    execFileSync(initDb, ['-D', dataDir, '-U', 'trevori_test', '--auth=trust', '--encoding=UTF8', '--locale=C'], {
      stdio: 'pipe',
    });

    const port = await getEphemeralPort();
    execFileSync(pgCtl, ['-D', dataDir, '-l', logFile, '-o', `-p ${port} -h 127.0.0.1 -k ${sockDir}`, 'start'], {
      stdio: 'pipe',
    });
    started = true;

    const cleanEnv = { ...process.env };
    for (const key of ['VERCEL_ENV', 'PREVIEW_DATABASE_URL', 'DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_PRISMA_URL']) {
      delete cleanEnv[key];
    }
    cleanEnv.FINANCIAL_TEST_DATABASE_URL = `postgres://trevori_test@127.0.0.1:${port}/trevori_financial_test`;
    cleanEnv.FINANCIAL_TEST_DATA_DIRECTORY = dataDir;

    const resetDb = () => {
      spawnSync(dropdb, ['--if-exists', '-h', '127.0.0.1', '-p', String(port), '-U', 'trevori_test', 'trevori_financial_test'], {
        stdio: 'pipe',
      });
      runCommand(createdb, ['-h', '127.0.0.1', '-p', String(port), '-U', 'trevori_test', 'trevori_financial_test'], {
        quiet: true,
      });
    };

    console.log('=== PG17 Sequential Run 1: server/paymentSchema.integration.test.mjs ===');
    resetDb();
    runCommand(process.execPath, ['--test', 'server/paymentSchema.integration.test.mjs'], { env: cleanEnv });

    console.log('=== PG17 Sequential Run 2: server/paymentOnly.integration.test.mjs ===');
    resetDb();
    runCommand(process.execPath, ['--test', 'server/paymentOnly.integration.test.mjs'], { env: cleanEnv });

    console.log('=== PG17 Concurrent Shared-DB Race Proof ===');
    resetDb();
    runCommand(
      process.execPath,
      ['--test', 'server/paymentSchema.integration.test.mjs', 'server/paymentOnly.integration.test.mjs'],
      { env: cleanEnv }
    );
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
