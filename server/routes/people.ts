import { Router } from 'express';
import { z } from 'zod';
import { getServiceSupabase } from '../db.ts';
import { getServerEnv } from '../env.ts';
import {
  resolveScopedClientId,
  requireSuperAdmin,
  assertTenantCompanyAccess,
  assertTenantPersonAccess,
  type AuthedRequest
} from '../auth.ts';
import { scanCompanyRosterServer, enrichSinglePersonLeadOcean, unlockPersonMobileLeadOcean } from '../services/leadOcean.ts';
import { verifyPersonEmailOnServer } from '../services/emailVerifier.ts';
import { fetchViaResidentialProxy, nextBotUserAgent } from '../services/residentialProxy.ts';
import { extractLinkedInPostsFromHtml } from '../../shared/linkedinPostsExtractor.ts';
import type {
  CreditLedgerAnalyticsResponse,
  CreditLedgerClientBreakdown,
  CreditLedgerEntryRow,
  IngestionSettings
} from '../../shared/types.ts';

export const peopleRouter = Router();

const IngestionSettingsBodySchema = z
  .object({
    maxContactsPerCompany: z.number().int().min(1).max(1000).optional(),
    filterMode: z.enum(['exclude', 'include', 'none']).optional(),
    excludedSeniorities: z.array(z.string()).optional(),
    includedSeniorities: z.array(z.string()).optional(),
    excludeSeniorities: z.array(z.string()).optional(),
    includeSeniorities: z.array(z.string()).optional()
  })
  .optional();

peopleRouter.post('/people/roster', async (req: AuthedRequest, res) => {
  const companyId = String(req.body?.companyId || '').trim();
  if (!(await assertTenantCompanyAccess(req, res, companyId))) return;

  const parsedSettings = IngestionSettingsBodySchema.safeParse(req.body?.ingestionSettings);
  if (!parsedSettings.success) {
    res.status(400).json({ error: parsedSettings.error.issues[0]?.message || 'Invalid ingestionSettings' });
    return;
  }

  const clientId = resolveScopedClientId(req, req.body?.clientId);
  const forceRefresh = req.authUser?.role === 'super_admin' && Boolean(req.body?.forceRefresh);
  const ingestionSettings = parsedSettings.data as IngestionSettings | undefined;
  const result = await scanCompanyRosterServer(companyId, {
    clientId,
    forceRefresh,
    ingestionSettings
  });
  res.json(result);
});

peopleRouter.post('/people/:id/enrich', async (req: AuthedRequest, res) => {
  const personId = String(req.params.id || '').trim();
  const person = await assertTenantPersonAccess(req, res, personId);
  if (!person) return;

  const clientId = resolveScopedClientId(req, req.body?.clientId);
  const forceRefresh = req.authUser?.role === 'super_admin' && Boolean(req.body?.forceRefresh);
  const result = await enrichSinglePersonLeadOcean(personId, clientId, { forceRefresh });
  if (!result.success) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

peopleRouter.post('/people/:id/verify-email', async (req: AuthedRequest, res) => {
  const personId = String(req.params.id || '').trim();
  const person = await assertTenantPersonAccess(req, res, personId);
  if (!person) return;

  const clientId = resolveScopedClientId(req, req.body?.clientId);
  const allowSafeCatchAll = Boolean(req.body?.allowSafeCatchAll);
  const unlockToPipeline = Boolean(req.body?.unlockToPipeline);
  const forceRetry = req.authUser?.role === 'super_admin' && Boolean(req.body?.forceRetry);

  const result = await verifyPersonEmailOnServer(personId, clientId, {
    allowSafeCatchAll,
    unlockToPipeline,
    forceRetry
  });
  res.json(result);
});

peopleRouter.post('/people/:id/unlock-mobile', async (req: AuthedRequest, res) => {
  const personId = String(req.params.id || '').trim();
  const person = await assertTenantPersonAccess(req, res, personId);
  if (!person) return;

  const clientId = resolveScopedClientId(req, req.body?.clientId);
  const result = await unlockPersonMobileLeadOcean(personId, clientId);
  res.json(result);
});

peopleRouter.post('/people/:id/unlock', async (req: AuthedRequest, res) => {
  const personId = String(req.params.id || '').trim();
  const person = await assertTenantPersonAccess(req, res, personId);
  if (!person) return;

  const clientId = resolveScopedClientId(req, req.body?.clientId);
  if (!clientId) {
    res.status(400).json({ error: 'Select a client workspace to unlock contacts.' });
    return;
  }
  const source = String(req.body?.source || 'manual_unlock');
  const stage = String(req.body?.stage || 'new_lead');
  const supabase = getServiceSupabase();

  const { data, error } = await supabase
    .from('client_unlocked_people')
    .upsert(
      {
        client_id: clientId,
        person_id: personId,
        source,
        stage,
        cost_credits: 0,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'client_id,person_id' }
    )
    .select()
    .single();

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  res.json({ success: true, record: data });
});

peopleRouter.all('/people/linkedin-posts', async (req: AuthedRequest, res) => {
  try {
    const targetInput = req.method === 'GET' ? req.query.url : req.body?.url;
    const personId = String(req.method === 'GET' ? req.query.personId || '' : req.body?.personId || '').trim();
    const forceRefresh =
      req.authUser?.role === 'super_admin' &&
      (req.method === 'GET'
        ? req.query.refresh === 'true' || req.query.forceRefresh === 'true'
        : Boolean(req.body?.refresh || req.body?.forceRefresh));

    if (personId) {
      const authorized = await assertTenantPersonAccess(req, res, personId);
      if (!authorized) return;
    } else if (req.authUser?.role !== 'super_admin') {
      res.status(403).json({ error: 'personId is required for workspace-scoped requests' });
      return;
    }

    const supabase = getServiceSupabase();
    let targetUrl = String(targetInput || '').trim();

    if (personId) {
      const { data: personRow } = await supabase
        .from('people')
        .select('linkedin_url, raw_data')
        .eq('id', personId)
        .maybeSingle();

      if (!targetUrl && personRow?.linkedin_url) targetUrl = personRow.linkedin_url;
      if (!forceRefresh && Array.isArray(personRow?.raw_data?.linkedin_posts) && personRow.raw_data.linkedin_posts.length > 0) {
        res.json({
          success: true,
          fromCache: true,
          count: personRow.raw_data.linkedin_posts.length,
          posts: personRow.raw_data.linkedin_posts
        });
        return;
      }
    }

    if (!targetUrl) {
      res.status(400).json({ error: 'Missing target LinkedIn URL or personId' });
      return;
    }

    let cleanUrl = targetUrl.startsWith('http') ? targetUrl : `https://${targetUrl}`;
    const parsed = new URL(cleanUrl);
    if (!parsed.hostname.includes('linkedin.com')) {
      res.status(400).json({ error: 'Target URL must be a linkedin.com profile URL' });
      return;
    }
    cleanUrl = `https://${parsed.hostname}${parsed.pathname.replace(/\/+$/, '')}`;

    const result = await fetchViaResidentialProxy(cleanUrl, { 'User-Agent': nextBotUserAgent() });
    if (result.status !== 200) {
      res.status(result.status || 502).json({ success: false, error: `LinkedIn returned ${result.status}`, posts: [] });
      return;
    }

    const posts = extractLinkedInPostsFromHtml(result.body);
    if (personId && posts.length > 0) {
      const { data: curr } = await supabase.from('people').select('raw_data').eq('id', personId).maybeSingle();
      await supabase
        .from('people')
        .update({
          raw_data: {
            ...(curr?.raw_data || {}),
            linkedin_posts: posts,
            linkedin_posts_fetched_at: new Date().toISOString()
          }
        })
        .eq('id', personId);
    }

    res.json({ success: true, fromCache: false, count: posts.length, posts });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch posts', posts: [] });
  }
});

peopleRouter.get('/credit-ledger', async (req: AuthedRequest, res) => {
  try {
    const rawClientParam = String(req.query.clientId || '').trim();
    const requestedClientId = rawClientParam && rawClientParam !== 'all' ? rawClientParam : undefined;
    const scopedClientId = resolveScopedClientId(req, requestedClientId);

    if (req.authUser?.role !== 'super_admin' && !scopedClientId) {
      res.status(403).json({ error: 'Workspace access required' });
      return;
    }

    const providerParam = String(req.query.provider || '').trim().toLowerCase();
    const providerFilter = providerParam && providerParam !== 'all' ? providerParam : null;

    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize || '25'), 10) || 25));
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    const supabase = getServiceSupabase();

    // 1. Paginated audit rows
    let rowsQuery = supabase
      .from('api_credit_ledger')
      .select('*, clients(name)', { count: 'exact' });

    if (scopedClientId) rowsQuery = rowsQuery.eq('client_id', scopedClientId);
    if (providerFilter) rowsQuery = rowsQuery.eq('provider', providerFilter);

    const { data: pageData, count, error: pageErr } = await rowsQuery
      .order('created_at', { ascending: false })
      .range(from, to);

    if (pageErr) {
      res.status(500).json({ error: pageErr.message });
      return;
    }

    const rows: CreditLedgerEntryRow[] = (pageData || []).map((d: any) => ({
      id: d.id,
      client_id: d.client_id ?? null,
      client_name: d.clients?.name || (d.client_id ? 'Unknown' : 'Admin / System'),
      provider: d.provider,
      operation: d.operation,
      credits_used: Number(d.credits_used) || 0,
      cost_usd: Number(d.cost_usd) || 0,
      target_name: d.target_name ?? null,
      target_email: d.target_email ?? null,
      target_domain: d.target_domain ?? null,
      person_id: d.person_id ?? null,
      company_id: d.company_id ?? null,
      status: d.status,
      created_at: d.created_at
    }));

    // 2. Aggregate full ledger history (paginated in 1000-row chunks; never capped at 200)
    const { data: clientsData } = await supabase.from('clients').select('id, name');
    const clientNameMap = new Map<string, string>();
    for (const c of clientsData || []) {
      clientNameMap.set(c.id, c.name);
    }

    const breakdownMap = new Map<string, CreditLedgerClientBreakdown>();
    const ADMIN_KEY = 'admin_internal';

    if (!scopedClientId) {
      for (const [id, name] of clientNameMap.entries()) {
        breakdownMap.set(id, {
          clientId: id,
          clientName: name,
          leadoceanUnlocks: 0,
          companyScans: 0,
          reoonPermutations: 0,
          cacheHits: 0,
          totalCredits: 0,
          totalCostUsd: 0,
          lastActivityAt: null
        });
      }
      breakdownMap.set(ADMIN_KEY, {
        clientId: ADMIN_KEY,
        clientName: 'Admin / System Internal',
        leadoceanUnlocks: 0,
        companyScans: 0,
        reoonPermutations: 0,
        cacheHits: 0,
        totalCredits: 0,
        totalCostUsd: 0,
        lastActivityAt: null
      });
    }

    let totalCredits = 0;
    let totalCostUsd = 0;
    let cacheHits = 0;
    let aggOffset = 0;
    const AGG_CHUNK = 1000;

    while (true) {
      let aggQuery = supabase
        .from('api_credit_ledger')
        .select('client_id, provider, operation, credits_used, cost_usd, status, created_at')
        .order('created_at', { ascending: false })
        .range(aggOffset, aggOffset + AGG_CHUNK - 1);

      if (scopedClientId) aggQuery = aggQuery.eq('client_id', scopedClientId);
      if (providerFilter) aggQuery = aggQuery.eq('provider', providerFilter);

      const { data: chunk, error: aggErr } = await aggQuery;
      if (aggErr || !chunk || chunk.length === 0) break;

      for (const r of chunk) {
        const credits = Number(r.credits_used) || 0;
        const cost = Number(r.cost_usd) || 0;
        const isCache =
          r.provider === 'cache' || r.operation === 'cache_reveal' || r.status === 'cached';

        totalCredits += credits;
        totalCostUsd += cost;
        if (isCache) cacheHits += 1;

        const cKey = r.client_id || ADMIN_KEY;
        if (!breakdownMap.has(cKey)) {
          breakdownMap.set(cKey, {
            clientId: cKey,
            clientName: r.client_id ? clientNameMap.get(cKey) || 'Unknown Account' : 'Admin / System Internal',
            leadoceanUnlocks: 0,
            companyScans: 0,
            reoonPermutations: 0,
            cacheHits: 0,
            totalCredits: 0,
            totalCostUsd: 0,
            lastActivityAt: null
          });
        }

        const entry = breakdownMap.get(cKey)!;
        if (!entry.lastActivityAt) entry.lastActivityAt = r.created_at;
        entry.totalCredits += credits;
        entry.totalCostUsd += cost;

        if (isCache) {
          entry.cacheHits += 1;
        } else if (r.provider === 'leadocean' || r.provider === 'ai_ark') {
          if (r.operation === 'company_roster_scan') entry.companyScans += 1;
          else entry.leadoceanUnlocks += 1;
        } else if (r.provider === 'reoon') {
          entry.reoonPermutations += 1;
        }
      }

      if (chunk.length < AGG_CHUNK) break;
      aggOffset += AGG_CHUNK;
    }

    const clientBreakdown = Array.from(breakdownMap.values())
      .map((b) => ({ ...b, totalCostUsd: Number(b.totalCostUsd.toFixed(4)) }))
      .sort((a, b) => b.totalCredits + b.cacheHits - (a.totalCredits + a.cacheHits));

    const payload: CreditLedgerAnalyticsResponse = {
      rows,
      total: count || 0,
      page,
      pageSize,
      summary: {
        totalCredits,
        totalCostUsd: Number(totalCostUsd.toFixed(4)),
        cacheHits,
        cacheSavingsUsd: Number((cacheHits * 0.05).toFixed(2))
      },
      clientBreakdown
    };

    res.json(payload);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to load credit ledger' });
  }
});

peopleRouter.get('/credit-ledger/balances', requireSuperAdmin, async (_req, res) => {
  const env = getServerEnv();
  const out: Record<string, any> = {
    leadocean: { ok: false, remainingCredits: null },
    reoon: { ok: false }
  };

  if (env.LEADOCEAN_API_KEY) {
    try {
      const r = await fetch('https://api.leadocean.io/v1/account', {
        headers: { 'x-api-key': env.LEADOCEAN_API_KEY }
      });
      if (r.ok) {
        const data = (await r.json()) as any;
        const remainingCredits =
          data?.credits ??
          data?.remaining_credits ??
          data?.balance ??
          data?.data?.credits ??
          data?.data?.remaining_credits ??
          data?.data?.balance ??
          data?.enrichment_credits ??
          null;
        out.leadocean = { ok: true, remainingCredits, data };
      }
    } catch {}
  }

  if (env.REOON_API_KEY) {
    try {
      const r = await fetch(
        `https://emailverifier.reoon.com/api/v1/check-account-balance/?key=${encodeURIComponent(env.REOON_API_KEY)}`
      );
      if (r.ok) {
        out.reoon = { ok: true, data: await r.json() };
      }
    } catch {}
  }

  res.json(out);
});
