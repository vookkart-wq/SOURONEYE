import crypto from 'crypto';
import { getServiceSupabase } from '../db.ts';
import { cleanCorporateDomain } from '../../shared/emailPermutations.ts';
import { normalizeLinkedInCompanyUrl } from '../../shared/jobHtmlParser.ts';

export interface TamCompanyInput {
  name?: string;
  domain?: string;
  linkedin_url?: string;
  employee_range?: string;
}

export interface TamIngestionSummary {
  totalSubmitted: number;
  existingLinked: number;
  newQueued: number;
  skippedInvalid: number;
}

/**
 * Deduplicates incoming TAM accounts against master_companies (by linkedin_url or domain),
 * links existing accounts to client_tams with zero scraping cost, and automatically
 * queues brand-new accounts into background_jobs for server enrichment.
 */
export async function ingestTamCompaniesServer(
  rows: TamCompanyInput[],
  clientId: string | null
): Promise<TamIngestionSummary> {
  const supabase = getServiceSupabase();

  const normalizedRows: Array<{
    name: string;
    domain: string | null;
    linkedin_url: string;
    employee_range: string | null;
  }> = [];

  let skippedInvalid = 0;
  const seenLi = new Set<string>();

  for (const r of rows) {
    const cleanLi = normalizeLinkedInCompanyUrl(r.linkedin_url || '');
    const cleanDom = cleanCorporateDomain(r.domain || '', false) || null;
    const cleanName = (r.name || '').trim() || cleanDom || '';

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

    if (seenLi.has(finalLi)) continue;
    seenLi.add(finalLi);

    normalizedRows.push({
      name: cleanName || 'Unnamed Company',
      domain: cleanDom,
      linkedin_url: finalLi,
      employee_range: (r.employee_range || '').trim() || null
    });
  }

  let existingLinked = 0;
  let newQueued = 0;
  const CHUNK_SIZE = 500;

  for (let i = 0; i < normalizedRows.length; i += CHUNK_SIZE) {
    const chunk = normalizedRows.slice(i, i + CHUNK_SIZE);
    const urls = chunk.map((c) => c.linkedin_url);
    const domains = chunk.map((c) => c.domain).filter((d): d is string => Boolean(d));

    const existingByUrl = new Map<string, string>();
    const existingByDomain = new Map<string, string>();

    const { data: urlMatches } = await supabase
      .from('master_companies')
      .select('id, linkedin_url, domain')
      .in('linkedin_url', urls);

    for (const m of urlMatches || []) {
      existingByUrl.set(m.linkedin_url, m.id);
      if (m.domain) existingByDomain.set(m.domain.toLowerCase(), m.id);
    }

    if (domains.length > 0) {
      const { data: domMatches } = await supabase
        .from('master_companies')
        .select('id, domain')
        .in('domain', domains);
      for (const m of domMatches || []) {
        if (m.domain) existingByDomain.set(m.domain.toLowerCase(), m.id);
      }
    }

    const companyIdsToLink: string[] = [];
    const newCompanies: typeof normalizedRows = [];

    for (const item of chunk) {
      const matchedId =
        existingByUrl.get(item.linkedin_url) ||
        (item.domain ? existingByDomain.get(item.domain.toLowerCase()) : undefined);

      if (matchedId) {
        companyIdsToLink.push(matchedId);
        existingLinked++;
      } else {
        newCompanies.push(item);
      }
    }

    if (newCompanies.length > 0) {
      const { data: inserted, error: insErr } = await supabase
        .from('master_companies')
        .upsert(
          newCompanies.map((c) => ({
            ...c,
            status: 'pending_enrichment',
            updated_at: new Date().toISOString()
          })),
          { onConflict: 'linkedin_url' }
        )
        .select('id');

      if (insErr) {
        console.error('[TamIngestion] Insert error:', insErr.message);
      } else if (inserted && inserted.length > 0) {
        newQueued += inserted.length;
        for (const row of inserted) {
          companyIdsToLink.push(row.id);
        }

        // Enqueue background enrichment jobs automatically in batches of 1
        const bgJobs = inserted.map((row) => ({
          job_type: 'company_enrich',
          client_id: clientId,
          payload: { companyId: row.id },
          status: 'queued',
          priority: 3
        }));
        for (let j = 0; j < bgJobs.length; j += 200) {
          await supabase.from('background_jobs').insert(bgJobs.slice(j, j + 200));
        }
      }
    }

    if (clientId && companyIdsToLink.length > 0) {
      const uniqueLinkIds = Array.from(new Set(companyIdsToLink));
      const links = uniqueLinkIds.map((company_id) => ({ client_id: clientId, company_id }));
      await supabase
        .from('client_tams')
        .upsert(links, { onConflict: 'client_id,company_id', ignoreDuplicates: true });
    }
  }

  return {
    totalSubmitted: rows.length,
    existingLinked,
    newQueued,
    skippedInvalid
  };
}
