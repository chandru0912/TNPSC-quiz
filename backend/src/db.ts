import { Pool, PoolConfig } from 'pg';
import dotenv from 'dotenv';
import dns from 'dns';
import path from 'path';

const isVercel = Boolean(process.env.VERCEL);

if (!isVercel) {
  // Deterministic dotenv loading order: backend/.env takes precedence for local development
  dotenv.config({ path: path.resolve(__dirname, '../.env') });
  dotenv.config({ path: path.resolve(process.cwd(), 'backend/.env') });
  dotenv.config();
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function isLocalHostname(hostname: string | null | undefined): boolean {
  if (!hostname) return false;
  return LOCAL_HOSTNAMES.has(hostname.trim().toLowerCase());
}

export type DatabaseEnvMode = 'local' | 'production';

export const dbEnvMode: DatabaseEnvMode = (() => {
  if (isVercel) return 'production';
  const explicit = String(process.env.DB_ENV || '').trim().toLowerCase();
  if (explicit === 'local' || explicit === 'development' || explicit === 'dev') return 'local';
  if (explicit === 'production' || explicit === 'prod' || explicit === 'neon') return 'production';
  return process.env.NODE_ENV === 'production' ? 'production' : 'local';
})();

function cleanEnvValue(raw: string | undefined): string {
  return (raw || '').trim().replace(/^["']+|["']+$/g, '').trim();
}

function parsePort(raw: string | undefined, fallback = 5432): number {
  const port = Number.parseInt(cleanEnvValue(raw), 10);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : fallback;
}

const rawConnectionString = cleanEnvValue(process.env.DATABASE_URL || process.env.POSTGRES_URL);
const hasExplicitPgVars = Boolean(process.env.PGHOST && process.env.PGUSER && process.env.PGPASSWORD);

let parsedUrl: URL | null = null;
if (rawConnectionString) {
  try {
    parsedUrl = new URL(rawConnectionString);
  } catch {
    throw new Error(
      '[DB Config Error] Invalid DATABASE_URL / POSTGRES_URL format. Expected postgresql://user:password@host:port/database'
    );
  }
}

const resolvedHost = (parsedUrl?.hostname || process.env.PGHOST || '').trim();
const resolvedPort = parsePort(parsedUrl?.port || process.env.PGPORT);
const resolvedDatabase = (
  parsedUrl?.pathname?.replace(/^\//, '') ||
  process.env.PGDATABASE ||
  (dbEnvMode === 'local' ? 'tnpsc_study_hub' : 'neondb')
).trim();

export const isLocalHost = isLocalHostname(resolvedHost);

// STRICT ENVIRONMENT GUARD: Local development must NEVER accidentally connect to Neon/cloud DB
if (dbEnvMode === 'local' && !isVercel && resolvedHost && !isLocalHost) {
  throw new Error(
    `[DB Safety Guard] Refusing to connect to non-local host "${resolvedHost}" while DB_ENV=local. ` +
      `Configure DATABASE_URL in backend/.env to point to localhost:5432/tnpsc_study_hub (never Neon during local dev).`
  );
}

// Only install public DNS fallback when connecting to a cloud/remote PostgreSQL host outside Vercel
if (!isVercel && !isLocalHost && resolvedHost) {
  const globalKey = '__tnpscDnsFallbackInstalled';
  if (!(globalThis as any)[globalKey]) {
    (globalThis as any)[globalKey] = true;
    const fallbackResolver = new dns.Resolver();
    fallbackResolver.setServers(['8.8.8.8', '1.1.1.1']);
    const dnsCache = new Map<string, { addresses: string[]; expiresAt: number }>();
    const origLookup = dns.lookup.bind(dns);

    (dns as any).lookup = function patchedLookup(
      hostname: string,
      options: any,
      callback?: any
    ) {
      if (typeof options === 'function') {
        callback = options;
        options = {};
      }
      const opts = typeof options === 'number' ? { family: options } : options || {};

      origLookup(hostname, opts, (err: NodeJS.ErrnoException | null, address: any, family?: number) => {
        if (!err || err.code !== 'ENOTFOUND' || !hostname || isLocalHostname(hostname)) {
          return callback(err, address, family);
        }

        const cached = dnsCache.get(hostname);
        if (cached && cached.expiresAt > Date.now() && cached.addresses.length > 0) {
          if (opts.all) {
            return callback(
              null,
              cached.addresses.map((a) => ({ address: a, family: 4 }))
            );
          }
          return callback(null, cached.addresses[0], 4);
        }

        fallbackResolver.resolve4(hostname, (rErr, addrs) => {
          if (rErr || !addrs || addrs.length === 0) {
            return callback(err);
          }
          dnsCache.set(hostname, { addresses: addrs, expiresAt: Date.now() + 60_000 });
          if (opts.all) {
            return callback(
              null,
              addrs.map((a) => ({ address: a, family: 4 }))
            );
          }
          return callback(null, addrs[0], 4);
        });
      });
    };
  }
}

export const isProductionOrCloud = !isLocalHost && (isVercel || dbEnvMode === 'production');
export const isPooledNeonHost = /-pooler\./i.test(resolvedHost);

// Disable SSL strictly for local PostgreSQL; enable SSL for Neon/cloud production
const sslConfig: PoolConfig['ssl'] = isLocalHost
  ? false
  : { rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED === 'true' };

/**
 * Normalizes PostgreSQL connection strings so `pg` does not conflict between
 * URL query `sslmode=...` parameters and explicit `PoolConfig.ssl` settings.
 */
function normalizeConnectionStringForPg(rawUrl: string): string {
  if (!rawUrl || isLocalHost) return rawUrl;
  try {
    const u = new URL(rawUrl);
    u.searchParams.delete('sslmode');
    u.searchParams.delete('channel_binding');
    return u.toString();
  } catch {
    return rawUrl;
  }
}

export function getDirectDatabaseUrl(): string {
  if (dbEnvMode === 'local' && !isVercel) {
    return rawConnectionString;
  }
  return (process.env.DIRECT_URL || rawConnectionString).trim();
}

export function getDatabaseIdentity() {
  return {
    dbEnv: dbEnvMode,
    host: resolvedHost || 'unconfigured',
    port: Number.isFinite(resolvedPort) ? resolvedPort : 5432,
    database: resolvedDatabase,
    isLocalHost,
    isPooled: isPooledNeonHost,
    sslEnabled: Boolean(sslConfig),
    isServerless: isVercel,
  };
}

const DB_ERROR_CONNECTIVITY_CODES = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08P01',
  '28P01',
  '57P01',
  '57P02',
  '57P03',
]);

const DB_ERROR_QUOTA_CODES = new Set(['53000', '53100', '53200', '53300']);

export function isDatabaseConnectivityError(err: any): boolean {
  if (!err) return false;
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || '');
  return (
    DB_ERROR_CONNECTIVITY_CODES.has(code) ||
    DB_ERROR_QUOTA_CODES.has(code) ||
    code === '57014' ||
    /getaddrinfo|econnrefused|enotfound|etimedout|connection terminated|timeout exceeded when trying to connect|password authentication failed|exceeded the quota|insufficient_resources|statement timeout/i.test(
      msg
    )
  );
}

export function classifyDatabaseError(err: any): {
  httpStatus: 503 | 504;
  errorCode: 'DATABASE_QUOTA_EXCEEDED' | 'DATABASE_AUTH_FAILED' | 'DATABASE_QUERY_TIMEOUT' | 'DATABASE_UNAVAILABLE';
  message: string;
} {
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || '');

  if (DB_ERROR_QUOTA_CODES.has(code) || /exceeded the quota|insufficient_resources/i.test(msg)) {
    return {
      httpStatus: 503,
      errorCode: 'DATABASE_QUOTA_EXCEEDED',
      message: 'Database resource or compute quota exceeded. Please check Neon Console limits.',
    };
  }
  if (code === '28P01' || /password authentication failed/i.test(msg)) {
    return {
      httpStatus: 503,
      errorCode: 'DATABASE_AUTH_FAILED',
      message: 'Database authentication failed. Please verify DATABASE_URL credentials in environment variables.',
    };
  }
  if (code === '57014' || /statement timeout|query read timeout/i.test(msg)) {
    return {
      httpStatus: 504,
      errorCode: 'DATABASE_QUERY_TIMEOUT',
      message: 'Database query timed out before completion. Please retry shortly.',
    };
  }
  return {
    httpStatus: 503,
    errorCode: 'DATABASE_UNAVAILABLE',
    message: 'Database connection unavailable. Please try again shortly.',
  };
}

const parsedPoolMax = Number(process.env.PG_POOL_MAX);
const poolSettings = {
  max: Number.isFinite(parsedPoolMax) && parsedPoolMax > 0 ? parsedPoolMax : isVercel ? 5 : 10,
  connectionTimeoutMillis: isVercel ? 7500 : 10000,
  idleTimeoutMillis: isVercel ? 8000 : 20000,
  maxUses: isVercel ? 500 : 7500,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
  statement_timeout: isVercel ? 12000 : 20000,
  query_timeout: isVercel ? 12000 : 20000,
  allowExitOnIdle: isVercel,
};

function buildPoolConfig(): PoolConfig {
  if (rawConnectionString && parsedUrl) {
    // Build explicit config from parsed components instead of handing the raw
    // connection string to pg: a malformed port/query value in the hosting
    // env (e.g. port=NaN) otherwise breaks every connection in production.
    return {
      host: parsedUrl.hostname,
      port: parsePort(parsedUrl.port || process.env.PGPORT),
      database: decodeURIComponent(parsedUrl.pathname.replace(/^\//, '')) || resolvedDatabase,
      user: decodeURIComponent(parsedUrl.username || ''),
      password: decodeURIComponent(parsedUrl.password || ''),
      ssl: sslConfig,
      ...poolSettings,
    };
  }

  if (hasExplicitPgVars) {
    return {
      host: cleanEnvValue(process.env.PGHOST),
      // Invalid PGPORT values (quotes/placeholders in hosting env settings)
      // previously produced NaN and broke every DB connection in production.
      port: parsePort(process.env.PGPORT),
      database: cleanEnvValue(process.env.PGDATABASE) || (dbEnvMode === 'local' ? 'tnpsc_study_hub' : 'neondb'),
      user: cleanEnvValue(process.env.PGUSER),
      password: process.env.PGPASSWORD,
      ssl: sslConfig,
      ...poolSettings,
    };
  }

  if (process.env.NODE_ENV === 'test') {
    // CI unit tests import modules that load db.ts but never open a connection.
    // Return a dummy local config instead of crashing at import time; production
    // and development still fail fast below when no database is configured.
    return {
      host: '127.0.0.1',
      port: 5432,
      database: 'tnpsc_ci_test',
      user: 'tnpsc_ci',
      password: 'tnpsc_ci_ephemeral_password',
      ...poolSettings,
    };
  }

  throw new Error(
    '[DB Config Error] Missing DATABASE_URL (or POSTGRES_URL / PGHOST+PGUSER+PGPASSWORD). ' +
      'For local development, set DB_ENV=local and DATABASE_URL=postgresql://<user>:<password>@localhost:5432/tnpsc_study_hub in backend/.env. ' +
      'For Vercel production, configure Neon DATABASE_URL in Vercel Environment Variables.'
  );
}

const config: PoolConfig = buildPoolConfig();

export const pool = new Pool(config);

// Prevent unhandled idle client errors from crashing the Node/Express process
pool.on('error', (err) => {
  console.error('Unexpected PostgreSQL pool idle client error:', err.message);
});

export default pool;
