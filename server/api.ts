import express from 'express';
import { z } from 'zod';
import { getServerEnv, type ServerEnv } from './env.ts';
import { getServiceSupabase } from './db.ts';
import { createPgClient } from './pgClient.ts';
import {
  handleSessionCheck,
  handleSessionLogin,
  handleSessionLogout,
  requireApiAuth,
  requireSuperAdmin,
  type AuthedRequest
} from './auth.ts';
import { teamRouter } from './routes/team.ts';
import { tamRouter } from './routes/tam.ts';
import { radarRouter } from './routes/radar.ts';
import { jobsRouter } from './routes/jobs.ts';
import { peopleRouter } from './routes/people.ts';
import { exportsRouter } from './routes/exports.ts';
import { buildProxiesRouter } from './routes/proxies.ts';

const env = getServerEnv();
export const app = express();
app.disable('x-powered-by');

// Parse JSON bodies for API routes
app.use(express.json({ limit: '15mb' }));

// ─── AI Priority Cascade & Portal Helpers ────────────────────────────────────
const CASCADE_PORTALS = ['openai', 'deepseek', 'openrouter', 'bitdeer', 'deepinfra'] as const;
type CascadePortalId = (typeof CASCADE_PORTALS)[number];
type TestablePortalId = CascadePortalId | 'leadocean' | 'reoon';

const DEFAULT_CASCADE_MODELS: Record<CascadePortalId, string> = {
  openai: 'gpt-6-luna',
  deepseek: 'deepseek-chat',
  openrouter: 'openai/gpt-6-luna',
  bitdeer: 'deepseek-ai/DeepSeek-V3',
  deepinfra: 'deepseek-ai/DeepSeek-V4.1-Flash-1214'
};

export interface AiCascadeTier {
  portal: CascadePortalId;
  tier: number;
  priority: number;
  enabled: boolean;
  model: string;
  configured: boolean;
}

const CascadeTierInputSchema = z.object({
  portal: z.enum(CASCADE_PORTALS),
  enabled: z.boolean(),
  model: z.string().trim().min(1).max(200),
  tier: z.number().int().min(1).max(20).optional(),
  priority: z.number().int().min(1).max(20).optional()
});

const CascadeSaveSchema = z.object({
  tiers: z.array(CascadeTierInputSchema).min(1).max(10).optional(),
  cascade: z.array(CascadeTierInputSchema).min(1).max(10).optional(),
  enableDeterministicFallback: z.boolean().optional()
});

function getPortalServerKey(serverEnv: ServerEnv, portal: TestablePortalId): string | undefined {
  switch (portal) {
    case 'openai':
      return serverEnv.OPENAI_API_KEY;
    case 'deepseek':
      return serverEnv.DEEPSEEK_API_KEY;
    case 'openrouter':
      return serverEnv.OPENROUTER_API_KEY;
    case 'bitdeer':
      return serverEnv.BITDEER_API_KEY;
    case 'deepinfra':
      return serverEnv.DEEPINFRA_API_KEY;
    case 'leadocean':
      return serverEnv.LEADOCEAN_API_KEY;
    case 'reoon':
      return serverEnv.REOON_API_KEY;
  }
}

export function buildDefaultAiCascade(serverEnv: ServerEnv): {
  tiers: AiCascadeTier[];
  enableDeterministicFallback: boolean;
} {
  const tiers: AiCascadeTier[] = [
    {
      portal: 'openai',
      tier: 1,
      priority: 1,
      enabled: Boolean(serverEnv.OPENAI_API_KEY),
      model: DEFAULT_CASCADE_MODELS.openai,
      configured: Boolean(serverEnv.OPENAI_API_KEY)
    }
  ];

  const secondaryPortals: CascadePortalId[] = ['deepseek', 'openrouter', 'bitdeer', 'deepinfra'];
  for (const portal of secondaryPortals) {
    if (getPortalServerKey(serverEnv, portal)) {
      const idx = tiers.length + 1;
      tiers.push({
        portal,
        tier: idx,
        priority: idx,
        enabled: true,
        model: DEFAULT_CASCADE_MODELS[portal],
        configured: true
      });
    }
  }

  return { tiers, enableDeterministicFallback: true };
}

function sanitizeCascadeForResponse(rawValue: any, serverEnv: ServerEnv) {
  const rawList = Array.isArray(rawValue?.tiers)
    ? rawValue.tiers
    : Array.isArray(rawValue?.cascade)
      ? rawValue.cascade
      : null;

  if (!rawList || rawList.length === 0) {
    return buildDefaultAiCascade(serverEnv);
  }

  const seen = new Set<CascadePortalId>();
  const sanitized: AiCascadeTier[] = [];
  for (const item of rawList) {
    if (!item || !CASCADE_PORTALS.includes(item.portal) || seen.has(item.portal)) continue;
    seen.add(item.portal);
    const portal = item.portal as CascadePortalId;
    const idx = sanitized.length + 1;
    sanitized.push({
      portal,
      tier: typeof item.tier === 'number' && item.tier >= 1 ? item.tier : idx,
      priority: typeof item.priority === 'number' && item.priority >= 1 ? item.priority : idx,
      enabled: Boolean(item.enabled),
      model: typeof item.model === 'string' && item.model.trim() ? item.model.trim() : DEFAULT_CASCADE_MODELS[portal],
      configured: Boolean(getPortalServerKey(serverEnv, portal))
    });
  }

  if (sanitized.length === 0) {
    return buildDefaultAiCascade(serverEnv);
  }

  sanitized.sort((a, b) => a.priority - b.priority || a.tier - b.tier);
  const normalized = sanitized.map((t, i) => ({
    ...t,
    priority: i + 1,
    tier: t.tier || i + 1
  }));

  return {
    tiers: normalized,
    enableDeterministicFallback: rawValue?.enableDeterministicFallback !== false,
    ...(rawValue?.updatedAt ? { updatedAt: rawValue.updatedAt } : {})
  };
}

function isUuid(val?: string | null): boolean {
  return Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 15_000): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ─── Public routes ───────────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'souroneye-api',
    uptimeSec: Math.round(process.uptime()),
    autoWorkerEnabled: env.AUTO_RADAR_WORKER_ENABLED === 'true',
    time: new Date().toISOString()
  });
});

app.post('/api/auth/session', handleSessionLogin);
app.get('/api/auth/session', handleSessionCheck);
app.delete('/api/auth/session', handleSessionLogout);

// ─── Authenticated API Gate ──────────────────────────────────────────────────
app.use('/api', requireApiAuth);

app.get('/api/admin/ai-portals/status', requireSuperAdmin, (_req, res) => {
  const mask = (key?: string) => {
    if (!key || key.length < 8) return '';
    return `${key.slice(0, 4)}••••••••••••••••••••${key.slice(-4)}`;
  };
  res.json({
    jev: { configured: !!env.JEV_API_KEY, displayMask: mask(env.JEV_API_KEY) },
    openai: { configured: !!env.OPENAI_API_KEY, displayMask: mask(env.OPENAI_API_KEY) },
    deepseek: { configured: !!env.DEEPSEEK_API_KEY, displayMask: mask(env.DEEPSEEK_API_KEY) },
    openrouter: { configured: !!env.OPENROUTER_API_KEY, displayMask: mask(env.OPENROUTER_API_KEY) },
    bitdeer: { configured: !!env.BITDEER_API_KEY, displayMask: mask(env.BITDEER_API_KEY) },
    deepinfra: { configured: !!env.DEEPINFRA_API_KEY, displayMask: mask(env.DEEPINFRA_API_KEY) },
    leadocean: { configured: !!env.LEADOCEAN_API_KEY, displayMask: mask(env.LEADOCEAN_API_KEY) },
    reoon: { configured: !!env.REOON_API_KEY, displayMask: mask(env.REOON_API_KEY) },
    dataimpulse: { configured: !!env.DATAIMPULSE_PROXY, displayMask: env.DATAIMPULSE_PROXY ? 'Configured' : '' }
  });
});

// Non-secret active cascade tiers for any authenticated workspace user (hiring-team selection)
app.post('/api/admin/metrics/recount', requireSuperAdmin, async (req: AuthedRequest, res) => {
  const clientId = req.body?.clientId ? String(req.body.clientId).trim() : null;
  if (clientId && !isUuid(clientId)) {
    res.status(400).json({ error: 'Invalid clientId' });
    return;
  }
  try {
    let payload: Record<string, any> = {};
    if (getServerEnv().DATABASE_URL) {
      const pgClient = createPgClient();
      try {
        await pgClient.connect();
        const r = await pgClient.query('SELECT public.refresh_metrics_summary($1::uuid) AS data', [
          clientId || null
        ]);
        payload = r.rows[0]?.data || {};
      } finally {
        await pgClient.end().catch(() => {});
      }
    } else {
      const supabase = getServiceSupabase();
      const { data, error } = await supabase.rpc('refresh_metrics_summary', {
        p_client_id: clientId || null
      });
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }
      payload = data || {};
    }
    res.json({ success: true, ...payload });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Metrics recount failed' });
  }
});

app.get('/api/ai-portals/active-tiers', async (_req: AuthedRequest, res) => {
  try {
    const serverEnv = getServerEnv();
    const supabase = getServiceSupabase();
    const { data } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', 'ai_priority_cascade')
      .maybeSingle();
    const sanitized = sanitizeCascadeForResponse(data?.value, serverEnv);
    const active = (sanitized.tiers || [])
      .filter((t) => t.enabled && t.configured)
      .sort((a, b) => a.priority - b.priority)
      .map((t) => ({ portal: t.portal, model: t.model, priority: t.priority }));
    res.json({ tiers: active });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to read active AI tiers' });
  }
});

// ─── Admin AI Priority Cascade & Portal Health Endpoints ─────────────────────
app.get('/api/admin/ai-portals/cascade', requireSuperAdmin, async (_req: AuthedRequest, res) => {
  try {
    const serverEnv = getServerEnv();
    const supabase = getServiceSupabase();
    const { data, error } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', 'ai_priority_cascade')
      .maybeSingle();

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    res.json(sanitizeCascadeForResponse(data?.value, serverEnv));
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to read AI priority cascade' });
  }
});

app.post('/api/admin/ai-portals/cascade', requireSuperAdmin, async (req: AuthedRequest, res) => {
  const parsed = CascadeSaveSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid cascade payload' });
    return;
  }

  const rawTiers = parsed.data.tiers || parsed.data.cascade;
  if (!rawTiers || rawTiers.length === 0) {
    res.status(400).json({ error: 'tiers array is required' });
    return;
  }

  const serverEnv = getServerEnv();
  const seen = new Set<CascadePortalId>();
  const deduped: Array<z.infer<typeof CascadeTierInputSchema>> = [];
  for (const item of rawTiers) {
    if (!seen.has(item.portal)) {
      seen.add(item.portal);
      deduped.push(item);
    }
  }

  deduped.sort((a, b) => (a.priority ?? a.tier ?? 999) - (b.priority ?? b.tier ?? 999));

  const updatedAt = new Date().toISOString();
  const persistedTiers = deduped.map((item, idx) => ({
    portal: item.portal,
    tier: item.tier ?? idx + 1,
    priority: idx + 1,
    enabled: item.enabled,
    model: item.model.trim()
  }));

  const valueToSave = {
    tiers: persistedTiers,
    enableDeterministicFallback: parsed.data.enableDeterministicFallback ?? true,
    updatedAt
  };

  try {
    const supabase = getServiceSupabase();
    const { error } = await supabase
      .from('system_settings')
      .upsert(
        {
          key: 'ai_priority_cascade',
          value: valueToSave,
          updated_at: updatedAt,
          updated_by: isUuid(req.authUser?.sub) ? req.authUser?.sub : null
        },
        { onConflict: 'key' }
      );

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    res.json({ success: true, ...sanitizeCascadeForResponse(valueToSave, serverEnv) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to save AI priority cascade' });
  }
});

app.post('/api/admin/ai-portals/test', requireSuperAdmin, async (req: AuthedRequest, res) => {
  const portalRaw = String(req.body?.portal || req.body?.provider || '').trim().toLowerCase();
  const validPortals: TestablePortalId[] = [
    'openai',
    'deepseek',
    'openrouter',
    'bitdeer',
    'deepinfra',
    'leadocean',
    'reoon'
  ];

  if (!validPortals.includes(portalRaw as TestablePortalId)) {
    res.status(400).json({ error: 'Invalid or unsupported portal' });
    return;
  }

  const portal = portalRaw as TestablePortalId;
  const serverEnv = getServerEnv();
  const key = getPortalServerKey(serverEnv, portal);
  if (!key) {
    res.json({
      ok: false,
      status: 0,
      latencyMs: 0,
      message: `${portal} API key is not configured on server`,
      details: { portal, configured: false }
    });
    return;
  }

  const t0 = Date.now();
  try {
    if (portal === 'leadocean') {
      const upstream = await fetchWithTimeout('https://api.leadocean.io/v1/account', {
        method: 'GET',
        headers: { 'x-api-key': key, Accept: 'application/json' }
      });
      const latencyMs = Date.now() - t0;
      const text = await upstream.text();
      let details: any = {};
      try {
        details = text ? JSON.parse(text) : {};
      } catch {
        details = { raw: text.slice(0, 300) };
      }
      res.json({
        ok: upstream.ok,
        status: upstream.status,
        latencyMs,
        message: upstream.ok ? 'LeadOcean account reachable' : details?.error || details?.message || `HTTP ${upstream.status}`,
        details
      });
      return;
    }

    if (portal === 'reoon') {
      const upstream = await fetchWithTimeout(
        `https://emailverifier.reoon.com/api/v1/check-account-balance/?key=${encodeURIComponent(key)}`,
        { method: 'GET', headers: { Accept: 'application/json' } }
      );
      const latencyMs = Date.now() - t0;
      const text = await upstream.text();
      let details: any = {};
      try {
        details = text ? JSON.parse(text) : {};
      } catch {
        details = { raw: text.slice(0, 300) };
      }
      const ok = upstream.ok && details?.status !== 'error';
      res.json({
        ok,
        status: upstream.status,
        latencyMs,
        message: ok ? 'Reoon balance check succeeded' : details?.reason || details?.message || `HTTP ${upstream.status}`,
        details
      });
      return;
    }

    const model = String(req.body?.model || DEFAULT_CASCADE_MODELS[portal]).trim();
    const isReasoningModel = /o1|o3|luna/i.test(model);

    const chatEndpoints: Record<CascadePortalId, string> = {
      openai: 'https://api.openai.com/v1/chat/completions',
      deepseek: 'https://api.deepseek.com/v1/chat/completions',
      openrouter: 'https://openrouter.ai/api/v1/chat/completions',
      bitdeer: 'https://api-inference.bitdeer.ai/v1/chat/completions',
      deepinfra: 'https://api.deepinfra.com/v1/openai/chat/completions'
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${key}`
    };
    if (portal === 'openrouter') {
      headers['HTTP-Referer'] = serverEnv.PUBLIC_APP_URL || 'https://souroneye.io';
      headers['X-Title'] = 'Souron Eye';
    } else if (portal === 'bitdeer') {
      headers['x-api-key'] = key;
    }

    const chatBody: Record<string, any> = {
      model,
      messages: [{ role: 'user', content: 'Reply with OK' }]
    };
    if (!isReasoningModel) {
      chatBody.max_tokens = 10;
      chatBody.temperature = 0;
    }

    let upstream = await fetchWithTimeout(chatEndpoints[portal], {
      method: 'POST',
      headers,
      body: JSON.stringify(chatBody)
    });

    // If gpt-6-luna is served only via OpenAI /v1/decisions, fallback-ping /v1/decisions cleanly
    if (!upstream.ok && portal === 'openai' && /luna/i.test(model) && (upstream.status === 400 || upstream.status === 404)) {
      upstream = await fetchWithTimeout('https://api.openai.com/v1/decisions', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          input: 'Health check ping',
          questions: [
            {
              name: 'status',
              instructions: 'Confirm service health.',
              type: 'choice',
              choices: [{ value: 'ok' }, { value: 'error' }]
            }
          ]
        })
      });
    }

    const latencyMs = Date.now() - t0;
    const text = await upstream.text();
    let parsedBody: any = {};
    try {
      parsedBody = text ? JSON.parse(text) : {};
    } catch {
      parsedBody = { raw: text.slice(0, 300) };
    }

    const ok = upstream.ok;
    const errMsg = parsedBody?.error?.message || parsedBody?.message || `HTTP ${upstream.status}`;
    res.json({
      ok,
      status: upstream.status,
      latencyMs,
      message: ok ? `${portal} (${model}) reachable` : errMsg,
      details: ok
        ? {
            portal,
            model: parsedBody?.model || model,
            id: parsedBody?.id || null
          }
        : { portal, model, error: errMsg }
    });
  } catch (err: any) {
    res.json({
      ok: false,
      status: 0,
      latencyMs: Date.now() - t0,
      message: err?.name === 'AbortError' ? 'Upstream health check timed out' : err?.message || 'Ping failed',
      details: { portal }
    });
  }
});

app.post('/api/admin/ai-portals/models', requireSuperAdmin, async (req: AuthedRequest, res) => {
  const portalRaw = String(req.body?.portal || req.body?.provider || '').trim().toLowerCase();
  if (!CASCADE_PORTALS.includes(portalRaw as CascadePortalId)) {
    res.status(400).json({ error: 'Invalid AI portal' });
    return;
  }

  const portal = portalRaw as CascadePortalId;
  const serverEnv = getServerEnv();
  const key = getPortalServerKey(serverEnv, portal);
  if (!key) {
    res.status(400).json({ error: `${portal} API key is not configured on server` });
    return;
  }

  const modelsEndpoints: Record<CascadePortalId, string> = {
    openai: 'https://api.openai.com/v1/models',
    deepseek: 'https://api.deepseek.com/v1/models',
    openrouter: 'https://openrouter.ai/api/v1/models',
    bitdeer: 'https://api-inference.bitdeer.ai/v1/models',
    deepinfra: 'https://api.deepinfra.com/v1/openai/models'
  };

  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${key}`
  };
  if (portal === 'openrouter') {
    headers['HTTP-Referer'] = serverEnv.PUBLIC_APP_URL || 'https://souroneye.io';
    headers['X-Title'] = 'Souron Eye';
  } else if (portal === 'bitdeer') {
    headers['x-api-key'] = key;
  }

  try {
    const upstream = await fetchWithTimeout(modelsEndpoints[portal], { method: 'GET', headers });
    const text = await upstream.text();
    if (!upstream.ok) {
      res.status(502).json({
        ok: false,
        portal,
        models: portal === 'openai' ? ['gpt-6-luna'] : [],
        error: `${portal} /models returned HTTP ${upstream.status}: ${text.slice(0, 200)}`
      });
      return;
    }

    const data = text ? JSON.parse(text) : {};
    const rawList: any[] = data?.data || data?.models || data?.items || (Array.isArray(data) ? data : []);
    let models = rawList
      .map((m: any) => (typeof m === 'string' ? m : String(m?.id || m?.name || m?.model_name || m?.model || '')))
      .filter(Boolean);

    if (portal === 'openai') {
      models = models
        .filter((id) => /gpt|o1|o3|o4|luna|chat/i.test(id) && !/audio|realtime|whisper|tts|dall-e|embedding|moderation|transcribe/i.test(id))
        .sort();
      models = ['gpt-6-luna', ...models.filter((id) => id !== 'gpt-6-luna')];
    } else if (portal === 'openrouter') {
      models = models.filter((id) => !/embed|moderation|image|vision-only/i.test(id)).sort();
    } else if (portal === 'deepinfra') {
      models = models.filter((id) => !/bge|embedding|whisper|tts|asr|stt|flux|sdxl|image|video/i.test(id)).sort();
    } else {
      models = Array.from(new Set(models)).sort();
    }

    res.json({ ok: true, portal, models });
  } catch (err: any) {
    res.status(502).json({
      ok: false,
      portal,
      models: portal === 'openai' ? ['gpt-6-luna'] : [],
      error: err?.message || `Failed to list models for ${portal}`
    });
  }
});

app.use('/api', teamRouter);
app.use('/api', tamRouter);
app.use('/api', radarRouter);
app.use('/api', jobsRouter);
app.use('/api', peopleRouter);
app.use('/api', exportsRouter);
app.use('/api', buildProxiesRouter());

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Unknown API endpoint' });
});

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[API] Unhandled error:', err);
  res.status(500).json({ error: err?.message || 'Internal server error' });
});

const port = parseInt(env.API_PORT || '4000', 10);
if (process.env.VITEST !== 'true') {
  const server = app.listen(port, () => {
    console.log(`[SouronEye API] Listening on http://0.0.0.0:${port}`);
  });
  const shutdown = (signal: string) => {
    console.log(`[SouronEye API] ${signal} received, closing HTTP server...`);
    const forceTimer = setTimeout(() => process.exit(1), 5000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
