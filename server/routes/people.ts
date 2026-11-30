import { Router } from 'express';
import { getServiceSupabase } from '../db.ts';
import { getServerEnv } from '../env.ts';
import { resolveScopedClientId, type AuthedRequest } from '../auth.ts';
import { scanCompanyRosterServer, enrichSinglePersonLeadOcean, unlockPersonMobileLeadOcean } from '../services/leadOcean.ts';
import { verifyPersonEmailOnServer } from '../services/emailVerifier.ts';
import { fetchViaResidentialProxy, nextBotUserAgent } from '../services/residentialProxy.ts';
import { extractLinkedInPostsFromHtml } from '../../shared/linkedinPostsExtractor.ts';

export const peopleRouter = Router();

peopleRouter.post('/people/roster', async (req: AuthedRequest, res) => {
  const companyId = String(req.body?.companyId || '').trim();
  if (!companyId) {
    res.status(400).json({ error: 'companyId is required' });
    return;
  }
  const clientId = resolveScopedClientId(req, req.body?.clientId);
  const forceRefresh = req.authUser?.role === 'super_admin' && Boolean(req.body?.forceRefresh);
  const result = await scanCompanyRosterServer(companyId, { clientId, forceRefresh });
  res.json(result);
});

peopleRouter.post('/people/:id/enrich', async (req: AuthedRequest, res) => {
  const personId = String(req.params.id || '').trim();
  const clientId = resolveScopedClientId(req, req.body?.clientId);
  const result = await enrichSinglePersonLeadOcean(personId, clientId);
  if (!result.success) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

peopleRouter.post('/people/:id/verify-email', async (req: AuthedRequest, res) => {
  const personId = String(req.params.id || '').trim();
  const clientId = resolveScopedClientId(req, req.body?.clientId);
  const allowSafeCatchAll = Boolean(req.body?.allowSafeCatchAll);
  const unlockToPipeline = Boolean(req.body?.unlockToPipeline);
  const forceRetry = Boolean(req.body?.forceRetry);

  const result = await verifyPersonEmailOnServer(personId, clientId, {
    allowSafeCatchAll,
    unlockToPipeline,
    forceRetry
  });
  res.json(result);
});

peopleRouter.post('/people/:id/unlock-mobile', async (req: AuthedRequest, res) => {
  const personId = String(req.params.id || '').trim();
  const clientId = resolveScopedClientId(req, req.body?.clientId);
  const result = await unlockPersonMobileLeadOcean(personId, clientId);
  res.json(result);
});

peopleRouter.post('/people/:id/unlock', async (req: AuthedRequest, res) => {
  const personId = String(req.params.id || '').trim();
  const clientId = resolveScopedClientId(req, req.body?.clientId);
  if (!clientId) {
    res.status(400).json({ error: 'Select a client workspace to unlock contacts into Pipeline.' });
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

peopleRouter.all('/people/linkedin-posts', async (req, res) => {
  try {
    const targetInput = req.method === 'GET' ? req.query.url : req.body?.url;
    const personId = String(req.method === 'GET' ? req.query.personId || '' : req.body?.personId || '').trim();
    const forceRefresh =
      req.method === 'GET'
        ? req.query.refresh === 'true' || req.query.forceRefresh === 'true'
        : Boolean(req.body?.refresh || req.body?.forceRefresh);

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

peopleRouter.get('/credit-ledger/balances', async (_req, res) => {
  const env = getServerEnv();
  const out: Record<string, any> = {
    leadocean: { ok: false },
    reoon: { ok: false }
  };

  if (env.LEADOCEAN_API_KEY) {
    try {
      const r = await fetch('https://api.leadocean.io/v1/account', {
        headers: { 'x-api-key': env.LEADOCEAN_API_KEY }
      });
      if (r.ok) {
        out.leadocean = { ok: true, data: await r.json() };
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
