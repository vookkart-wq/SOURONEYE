import crypto from 'crypto';
import fs from 'fs';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { from as copyFrom } from 'pg-copy-streams';
import { createPgClient } from '../pgClient.ts';
import { getServiceSupabase } from '../db.ts';
import { cleanCorporateDomain } from '../../shared/emailPermutations.ts';
import { normalizeLinkedInCompanyUrl } from '../../shared/jobHtmlParser.ts';

export interface TamImportRow {
  id: string;
  client_id: string | null;
  filename: string;
  file_path: string;
  file_size_bytes: number;
  status: string;
}

function detectColumns(headers: string[]) {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  let nameIdx = -1;
  let domainIdx = -1;
  let linkedinIdx = -1;
  let headcountIdx = -1;

  for (let i = 0; i < headers.length; i++) {
    const nh = norm(headers[i] || '');
    if (linkedinIdx === -1 && (nh.includes('linkedin') || nh.includes('companylinkedin'))) linkedinIdx = i;
    else if (domainIdx === -1 && (nh.includes('domain') || nh.includes('website') || nh === 'url' || nh === 'web'))
      domainIdx = i;
    else if (headcountIdx === -1 && (nh.includes('employee') || nh.includes('headcount') || nh.includes('size')))
      headcountIdx = i;
    else if (nameIdx === -1 && (nh.includes('company') || nh.includes('name') || nh.includes('organization')))
      nameIdx = i;
  }

  return { nameIdx, domainIdx, linkedinIdx, headcountIdx };
}

function csvEscape(val: string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '';
  if (/[",\r\n]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

/**
 * RFC-4180 streaming CSV row iterator over a UTF-8 file stream.
 * Uses constant memory even for multi-GB / 10M-row CSV files.
 */
async function* iterateCsvRecords(filePath: string): AsyncGenerator<string[]> {
  const stream = fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 256 * 1024 });
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let pendingQuote = false;
  let firstChunk = true;

  for await (const rawChunk of stream) {
    let chunk = rawChunk as string;
    if (firstChunk) {
      firstChunk = false;
      if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
    }

    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];

      if (pendingQuote) {
        pendingQuote = false;
        if (ch === '"') {
          field += '"';
          continue;
        }
        inQuotes = false;
        // fall through to normal delimiter/newline handling
      }

      if (inQuotes) {
        if (ch === '"') {
          pendingQuote = true;
        } else {
          field += ch;
        }
        continue;
      }

      if (ch === '"' && field.length === 0) {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        // ignore CR; LF ends the record
      } else if (ch === '\n') {
        row.push(field);
        field = '';
        if (row.length > 1 || (row.length === 1 && row[0].trim() !== '')) {
          yield row;
        }
        row = [];
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || (row.length === 1 && row[0].trim() !== '')) {
      yield row;
    }
  }
}

export async function processTamImportFile(importRow: TamImportRow): Promise<void> {
  const supabase = getServiceSupabase();
  const filePath = importRow.file_path;
  let pgClient: ReturnType<typeof createPgClient> | null = null;

  try {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Upload file missing on server disk (${importRow.filename})`);
    }

    pgClient = createPgClient();
    await pgClient.connect();

    await pgClient.query(`
      CREATE TEMP TABLE staging_tam_import (
        name TEXT,
        domain TEXT,
        linkedin_url TEXT,
        employee_range TEXT
      )
    `);

    let cols: ReturnType<typeof detectColumns> | null = null;
    let totalRows = 0;
    let validRows = 0;
    let skippedInvalid = 0;
    let lastProgressAt = Date.now();

    const updateProgress = async (force = false) => {
      const now = Date.now();
      if (!force && now - lastProgressAt < 2500) return;
      lastProgressAt = now;
      await supabase
        .from('tam_imports')
        .update({
          processed_rows: totalRows,
          total_rows: totalRows,
          skipped_invalid: skippedInvalid,
          updated_at: new Date().toISOString()
        })
        .eq('id', importRow.id);
    };

    async function* generateNormalizedCsvLines(): AsyncGenerator<string> {
      let batchBuf: string[] = [];
      for await (const rec of iterateCsvRecords(filePath)) {
        if (!cols) {
          cols = detectColumns(rec);
          continue;
        }
        totalRows++;
        const rawName = cols.nameIdx >= 0 ? rec[cols.nameIdx] || '' : '';
        const rawDom = cols.domainIdx >= 0 ? rec[cols.domainIdx] || '' : '';
        const rawLi = cols.linkedinIdx >= 0 ? rec[cols.linkedinIdx] || '' : '';
        const rawEmp = cols.headcountIdx >= 0 ? rec[cols.headcountIdx] || '' : '';

        const cleanLi = normalizeLinkedInCompanyUrl(rawLi);
        const cleanDomRaw = cleanCorporateDomain(rawDom, false);
        const cleanDom = cleanDomRaw ? cleanDomRaw.toLowerCase() : '';
        const cleanName = rawName.trim() || cleanDom || '';

        if (!cleanLi && !cleanName && !cleanDom) {
          skippedInvalid++;
          continue;
        }

        const finalLi =
          cleanLi ||
          `https://www.linkedin.com/company/pending-${crypto
            .createHash('sha1')
            .update((cleanDom || cleanName).toLowerCase())
            .digest('hex')
            .slice(0, 12)}`;

        const finalName = cleanName || 'Unnamed Company';
        const finalEmp = rawEmp.trim();

        validRows++;
        batchBuf.push(
          `${csvEscape(finalName)},${csvEscape(cleanDom || null)},${csvEscape(finalLi)},${csvEscape(finalEmp || null)}\n`
        );

        if (batchBuf.length >= 2000) {
          yield batchBuf.join('');
          batchBuf = [];
          await updateProgress(false);
        }
      }
      if (batchBuf.length > 0) {
        yield batchBuf.join('');
      }
    }

    const copyStream = pgClient.query(
      copyFrom(
        'COPY staging_tam_import (name, domain, linkedin_url, employee_range) FROM STDIN WITH (FORMAT csv)'
      )
    );
    await pipeline(Readable.from(generateNormalizedCsvLines()), copyStream);
    await updateProgress(true);

    // Deduplicate within staging (first by linkedin_url, then by non-null lowercase domain)
    await pgClient.query(`
      CREATE TEMP TABLE staging_dedup_li AS
      SELECT DISTINCT ON (linkedin_url)
        name,
        NULLIF(domain, '') AS domain,
        linkedin_url,
        NULLIF(employee_range, '') AS employee_range
      FROM staging_tam_import
      ORDER BY linkedin_url, (domain IS NULL), (name = 'Unnamed Company');

      CREATE TEMP TABLE staging_dedup AS
      SELECT DISTINCT ON (COALESCE(domain, 'li:' || linkedin_url))
        name, domain, linkedin_url, employee_range
      FROM staging_dedup_li
      ORDER BY COALESCE(domain, 'li:' || linkedin_url), (linkedin_url LIKE '%/pending-%');

      CREATE INDEX ON staging_dedup (linkedin_url);
      CREATE INDEX ON staging_dedup (domain) WHERE domain IS NOT NULL;
      ANALYZE staging_dedup;
    `);

    // Identify and skip blacklisted rows (by linkedin_url OR lower(domain))
    const blRes = await pgClient.query(`
      CREATE TEMP TABLE staging_blacklisted AS
      SELECT sd.linkedin_url
      FROM staging_dedup sd
      WHERE EXISTS (
        SELECT 1 FROM public.master_companies mc
        WHERE mc.status = 'blacklisted'
          AND (mc.linkedin_url = sd.linkedin_url OR (sd.domain IS NOT NULL AND lower(mc.domain) = sd.domain))
      );
      SELECT COUNT(*)::bigint AS cnt FROM staging_blacklisted;
    `);
    const skippedBlacklisted = Number((Array.isArray(blRes) ? blRes[1] : blRes)?.rows?.[0]?.cnt || 0);

    await pgClient.query(`
      CREATE TEMP TABLE staging_clean AS
      SELECT sd.*
      FROM staging_dedup sd
      WHERE NOT EXISTS (
        SELECT 1 FROM staging_blacklisted sb WHERE sb.linkedin_url = sd.linkedin_url
      );
      CREATE INDEX ON staging_clean (linkedin_url);
      CREATE INDEX ON staging_clean (domain) WHERE domain IS NOT NULL;
      ANALYZE staging_clean;
    `);

    // Match existing non-blacklisted companies (by linkedin_url or lower(domain))
    const matchedRes = await pgClient.query(`
      CREATE TEMP TABLE matched_existing AS
      SELECT DISTINCT mc.id
      FROM staging_clean sc
      JOIN public.master_companies mc
        ON mc.status <> 'blacklisted'
       AND (mc.linkedin_url = sc.linkedin_url OR (sc.domain IS NOT NULL AND lower(mc.domain) = sc.domain));
      SELECT COUNT(*)::bigint AS cnt FROM matched_existing;
    `);
    const reusedCount = Number((Array.isArray(matchedRes) ? matchedRes[1] : matchedRes)?.rows?.[0]?.cnt || 0);

    // Insert brand-new companies straight as status='pending_enrichment' (zero background_jobs rows, zero RETURNING bloat)
    const insertRes = await pgClient.query(`
      WITH new_rows AS (
        SELECT sc.name, sc.domain, sc.linkedin_url, sc.employee_range
        FROM staging_clean sc
        WHERE NOT EXISTS (
          SELECT 1 FROM public.master_companies mc
          WHERE mc.linkedin_url = sc.linkedin_url
             OR (sc.domain IS NOT NULL AND lower(mc.domain) = sc.domain)
        )
      )
      INSERT INTO public.master_companies (name, domain, linkedin_url, employee_range, status, updated_at)
      SELECT name, domain, linkedin_url, employee_range, 'pending_enrichment', NOW()
      FROM new_rows
      ON CONFLICT (linkedin_url) DO NOTHING
    `);
    const createdCount = insertRes.rowCount || 0;

    // Link all existing + newly created companies into client_tams when client_id is set
    let linkedCount = 0;
    if (importRow.client_id) {
      const linkRes = await pgClient.query(
        `
        INSERT INTO public.client_tams (client_id, company_id)
        SELECT $1::uuid, id FROM (
          SELECT mc.id
          FROM staging_clean sc
          JOIN public.master_companies mc
            ON mc.status <> 'blacklisted'
           AND (mc.linkedin_url = sc.linkedin_url OR (sc.domain IS NOT NULL AND lower(mc.domain) = sc.domain))
        ) all_ids
        ON CONFLICT (client_id, company_id) DO NOTHING
        `,
        [importRow.client_id]
      );
      linkedCount = linkRes.rowCount || 0;

      // Refresh client summary immediately (and global if new companies were created)
      await pgClient.query('SELECT public.refresh_metrics_summary($1::uuid)', [importRow.client_id]);
      if (createdCount > 0) {
        await pgClient.query('SELECT public.refresh_metrics_summary(NULL)');
      }
    } else if (createdCount > 0) {
      await pgClient.query('SELECT public.refresh_metrics_summary(NULL)');
    }

    await supabase
      .from('tam_imports')
      .update({
        status: 'completed',
        total_rows: totalRows,
        processed_rows: validRows + skippedInvalid,
        created_count: createdCount,
        reused_count: reusedCount,
        linked_count: linkedCount,
        skipped_blacklisted: skippedBlacklisted,
        skipped_invalid: skippedInvalid,
        locked_by: null,
        locked_at: null,
        finished_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq('id', importRow.id);

    console.log(
      `[TamStreamIngest] Completed ${importRow.filename}: total=${totalRows}, created=${createdCount}, reused=${reusedCount}, linked=${linkedCount}, blacklisted=${skippedBlacklisted}, invalid=${skippedInvalid}`
    );
  } catch (err: any) {
    console.error(`[TamStreamIngest] Failed ${importRow.filename}:`, err?.message);
    await supabase
      .from('tam_imports')
      .update({
        status: 'failed',
        error_message: err?.message || 'Streaming CSV ingestion failed',
        locked_by: null,
        locked_at: null,
        finished_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq('id', importRow.id);
  } finally {
    if (pgClient) {
      await pgClient.end().catch(() => {});
    }
    // Always remove temp CSV from VPS disk so disk never fills up
    await fs.promises.unlink(filePath).catch(() => {});
  }
}
