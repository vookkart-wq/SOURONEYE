import { Router } from 'express';
import { getServerEnv } from '../env.ts';
import { requireSuperAdmin } from '../auth.ts';

const UPSTREAM_TIMEOUT_MS = 30_000;

const AI_ALLOWED_ROUTES: Array<{ method: string; pattern: RegExp }> = [
  { method: 'POST', pattern: /^\/(?:v1\/(?:openai\/)?)?chat\/completions\/?$/ },
  { method: 'POST', pattern: /^\/(?:v1\/)?decisions\/?$/ },
  { method: 'GET', pattern: /^\/(?:v1\/(?:openai\/)?)?models\/?$/ }
];

const LEADOCEAN_ALLOWED_ROUTES: Array<{ method: string; pattern: RegExp }> = [
  { method: 'POST', pattern: /^\/v1\/people\/search\/?$/ },
  { method: 'POST', pattern: /^\/v1\/people\/enrich\/?$/ },
  { method: 'GET', pattern: /^\/v1\/account\/?$/ }
];

const REOON_ALLOWED_ROUTES: Array<{ method: string; pattern: RegExp }> = [
  { method: 'GET', pattern: /^\/v1\/check-account-balance\/?$/ },
  { method: 'POST', pattern: /^\/v1\/create-bulk-verification-task\/?$/ },
  { method: 'GET', pattern: /^\/v1\/get-result-bulk-verification-task\/?$/ }
];

function isRouteAllowed(method: string, rawUrl: string, rules: Array<{ method: string; pattern: RegExp }>): boolean {
  const pathname = new URL(rawUrl, 'http://localhost').pathname;
  return rules.some((r) => r.method === method.toUpperCase() && r.pattern.test(pathname));
}

async function fetchWithAbort(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function buildProxiesRouter(): Router {
  const env = getServerEnv();
  const router = Router();

  const createAiForwarder = (
    targetBase: string,
    serverKey?: string,
    extraHeaders: (key: string) => Record<string, string> = () => ({})
  ) => {
    return async (req: any, res: any) => {
      try {
        if (!isRouteAllowed(req.method, req.url, AI_ALLOWED_ROUTES)) {
          res.status(403).json({ error: 'Proxy route or method is not allowed' });
          return;
        }
        // Explicit custom header wins if supplied; NEVER forward user's Supabase JWT to AI providers
        const rawHeader = req.headers['x-provider-api-key'];
        const rawCustom = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
        const trimmedCustom = typeof rawCustom === 'string' ? rawCustom.trim() : '';
        const customKey =
          trimmedCustom && trimmedCustom !== 'undefined' && trimmedCustom !== 'null'
            ? trimmedCustom
            : '';
        const effectiveKey = customKey || serverKey || '';
        if (!effectiveKey) {
          res.status(400).json({ error: `API key not configured on server for ${targetBase}` });
          return;
        }

        const upstreamUrl = `${targetBase}${req.url}`;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${effectiveKey}`,
          ...extraHeaders(effectiveKey)
        };

        const init: RequestInit = { method: req.method, headers };
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          try {
            init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
          } catch {
            res.status(400).json({ error: 'Invalid request body' });
            return;
          }
        }

        const upstream = await fetchWithAbort(upstreamUrl, init);
        const text = await upstream.text();
        res
          .status(upstream.status)
          .setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json')
          .send(text);
      } catch (err: any) {
        const msg = err?.name === 'AbortError' ? 'AI proxy upstream timeout' : err?.message || `AI proxy error (${targetBase})`;
        res.status(502).json({ error: msg });
      }
    };
  };

  router.use('/openai', createAiForwarder('https://api.openai.com', env.OPENAI_API_KEY));
  router.use('/deepseek', createAiForwarder('https://api.deepseek.com', env.DEEPSEEK_API_KEY));
  router.use(
    '/openrouter',
    createAiForwarder('https://openrouter.ai/api/v1', env.OPENROUTER_API_KEY, () => ({
      'HTTP-Referer': env.PUBLIC_APP_URL || 'https://souroneye.io',
      'X-Title': 'Souron Eye'
    }))
  );
  router.use(
    '/bitdeer-inference',
    createAiForwarder('https://api-inference.bitdeer.ai', env.BITDEER_API_KEY, (k) => ({
      'x-api-key': k
    }))
  );
  router.use(
    '/bitdeer',
    createAiForwarder('https://api-inference.bitdeer.ai', env.BITDEER_API_KEY, (k) => ({
      'x-api-key': k
    }))
  );
  router.use('/deepinfra', createAiForwarder('https://api.deepinfra.com', env.DEEPINFRA_API_KEY));

  // LeadOcean reverse proxy (Super Admin only; regular users use /api/people/*)
  router.use('/leadocean', requireSuperAdmin, async (req, res) => {
    try {
      if (!isRouteAllowed(req.method, req.url, LEADOCEAN_ALLOWED_ROUTES)) {
        res.status(403).json({ error: 'LeadOcean proxy route or method is not allowed' });
        return;
      }
      const upstreamUrl = `https://api.leadocean.io${req.url}`;
      const clientKey = req.headers['x-api-key'] as string | undefined;
      const effectiveKey =
        clientKey && clientKey !== 'undefined' && clientKey !== 'null'
          ? clientKey
          : env.LEADOCEAN_API_KEY || '';

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      };
      if (effectiveKey) headers['x-api-key'] = effectiveKey;

      const init: RequestInit = { method: req.method, headers };
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.body && Object.keys(req.body).length > 0) {
        init.body = JSON.stringify(req.body);
      }
      const upstream = await fetchWithAbort(upstreamUrl, init);
      const text = await upstream.text();
      res.status(upstream.status).setHeader('Content-Type', 'application/json').send(text);
    } catch (err: any) {
      res.status(502).json({ error: err?.name === 'AbortError' ? 'LeadOcean proxy timeout' : err?.message || 'LeadOcean proxy error' });
    }
  });

  // Reoon proxy (Super Admin only; regular users use /api/people/*)
  router.use('/reoon', requireSuperAdmin, async (req, res) => {
    try {
      if (!isRouteAllowed(req.method, req.url, REOON_ALLOWED_ROUTES)) {
        res.status(403).json({ error: 'Reoon proxy route or method is not allowed' });
        return;
      }
      const parsed = new URL(req.url, 'http://localhost');
      const headerKey = req.headers['x-reoon-key'] as string | undefined;
      let key = headerKey && headerKey !== 'undefined' && headerKey !== 'null' ? headerKey : parsed.searchParams.get('key');
      if (!key || key === 'undefined' || key === 'null') key = env.REOON_API_KEY || '';
      if (key) parsed.searchParams.set('key', key);

      const upstreamUrl = `https://emailverifier.reoon.com/api${parsed.pathname}${parsed.search}`;
      if (req.method === 'GET') {
        const r = await fetchWithAbort(upstreamUrl, { headers: { Accept: 'application/json' } });
        res.status(r.status).setHeader('Content-Type', 'application/json').send(await r.text());
        return;
      }
      const payload = { ...(req.body || {}) };
      if (!payload.key || payload.key === 'undefined' || payload.key === 'null') {
        payload.key = env.REOON_API_KEY || '';
      }
      const r = await fetchWithAbort(upstreamUrl, {
        method: req.method,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload)
      });
      res.status(r.status).setHeader('Content-Type', 'application/json').send(await r.text());
    } catch (err: any) {
      res.status(502).json({ status: 'error', reason: err?.name === 'AbortError' ? 'Reoon proxy timeout' : err?.message || 'Reoon proxy error' });
    }
  });

  return router;
}
