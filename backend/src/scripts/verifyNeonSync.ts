import fs from 'fs';
import path from 'path';
import dns from 'dns';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import { createProductionPool, loadAndValidateProductionPgEnv } from '../utils/productionDbEnv';

// Install public DNS fallback for remote Neon hosts outside Vercel
const fallbackResolver = new dns.Resolver();
fallbackResolver.setServers(['8.8.8.8', '1.1.1.1']);
const origLookup = dns.lookup.bind(dns);
(dns as any).lookup = function patchedLookup(hostname: string, options: any, callback?: any) {
  if (typeof options === 'function') {
    callback = options;
    options = {};
  }
  const opts = typeof options === 'number' ? { family: options } : options || {};
  origLookup(hostname, opts, (err: any, address: any, family?: number) => {
    if (!err || err.code !== 'ENOTFOUND' || !hostname || hostname === 'localhost' || hostname === '127.0.0.1') {
      return callback(err, address, family);
    }
    fallbackResolver.resolve4(hostname, (rErr, addrs) => {
      if (rErr || !addrs?.length) return callback(err);
      if (opts.all) {
        return callback(null, addrs.map((a) => ({ address: a, family: 4 })));
      }
      return callback(null, addrs[0], 4);
    });
  });
};

interface TableSnapshot {
  extensions: string[];
  tableCounts: Record<string, number>;
  questionSummary: { total: number; active: number; stagingActive: number; publishedActive: number };
  studyNotesCount: number;
  previousPaperQuestionsCount: number;
}

async function inspectDatabase(pool: Pool): Promise<TableSnapshot> {
  const extRes = await pool.query<{ extname: string }>(
    `SELECT extname FROM pg_extension ORDER BY extname`
  );

  const countRes = await pool.query<{ table_name: string; exact_count: string }>(`
    SELECT c.relname AS table_name,
           (xpath('/row/cnt/text()', query_to_xml('SELECT count(*) AS cnt FROM public.' || quote_ident(c.relname), false, true, '')))[1]::text::bigint AS exact_count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY c.relname
  `);

  const tableCounts: Record<string, number> = {};
  for (const row of countRes.rows) {
    tableCounts[row.table_name] = Number(row.exact_count || 0);
  }

  let questionSummary = { total: 0, active: 0, stagingActive: 0, publishedActive: 0 };
  if ('questions' in tableCounts) {
    const qRes = await pool.query<{ total: number; active: number; staging_active: number; published_active: number }>(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS active,
        COUNT(*) FILTER (WHERE deleted_at IS NULL AND status = 'staging')::int AS staging_active,
        COUNT(*) FILTER (WHERE deleted_at IS NULL AND status = 'published')::int AS published_active
      FROM questions
    `);
    const r = qRes.rows[0];
    questionSummary = {
      total: r?.total || 0,
      active: r?.active || 0,
      stagingActive: r?.staging_active || 0,
      publishedActive: r?.published_active || 0,
    };
  }

  return {
    extensions: extRes.rows.map((r) => r.extname),
    tableCounts,
    questionSummary,
    studyNotesCount: tableCounts['study_notes'] ?? 0,
    previousPaperQuestionsCount: tableCounts['previous_year_paper_questions'] ?? 0,
  };
}

async function main(): Promise<void> {
  const localEnvPath = path.resolve(__dirname, '../../.env');
  const localCfg = dotenv.parse(fs.readFileSync(localEnvPath, 'utf8'));
  const localUrl = (localCfg.DATABASE_URL || '').trim();
  if (!localUrl) {
    throw new Error('Missing local DATABASE_URL in backend/.env');
  }
  const localHostname = new URL(localUrl).hostname;
  if (localHostname !== 'localhost' && localHostname !== '127.0.0.1') {
    throw new Error(`Expected local host in backend/.env, got "${localHostname}"`);
  }

  const prodCfg = loadAndValidateProductionPgEnv();
  const localPool = new Pool({ connectionString: localUrl, connectionTimeoutMillis: 8000 });
  const neonPool = createProductionPool(prodCfg);

  try {
    const [localSnap, neonSnap] = await Promise.all([
      inspectDatabase(localPool),
      inspectDatabase(neonPool),
    ]);

    const allTables = Array.from(
      new Set([...Object.keys(localSnap.tableCounts), ...Object.keys(neonSnap.tableCounts)])
    ).sort();

    const mismatches: Array<{ table: string; local: number | null; neon: number | null }> = [];
    for (const table of allTables) {
      const l = localSnap.tableCounts[table] ?? null;
      const n = neonSnap.tableCounts[table] ?? null;
      if (l !== n) {
        mismatches.push({ table, local: l, neon: n });
      }
    }

    const report = {
      localExtensions: localSnap.extensions,
      neonExtensions: neonSnap.extensions,
      localTables: Object.keys(localSnap.tableCounts).length,
      neonTables: Object.keys(neonSnap.tableCounts).length,
      questionSummaryComparison: {
        local: localSnap.questionSummary,
        neon: neonSnap.questionSummary,
      },
      studyNotesComparison: {
        local: localSnap.studyNotesCount,
        neon: neonSnap.studyNotesCount,
      },
      previousPaperQuestionsComparison: {
        local: localSnap.previousPaperQuestionsCount,
        neon: neonSnap.previousPaperQuestionsCount,
      },
      mismatchCount: mismatches.length,
      mismatches,
    };

    console.log(JSON.stringify(report, null, 2));

    if (mismatches.length > 0) {
      console.error(`SYNC MISMATCH DETECTED: ${mismatches.length} table(s) differ between Local and Neon.`);
      process.exitCode = 1;
    } else {
      console.log('SYNC VERIFIED: Local and Neon PostgreSQL match across all tables and row counts.');
    }
  } finally {
    await localPool.end().catch(() => {});
    await neonPool.end().catch(() => {});
  }
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[verifyNeonSync] Failed: ${msg}`);
  process.exit(1);
});
