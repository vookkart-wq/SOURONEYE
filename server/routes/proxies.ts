import { Router } from 'express';
import { getServerEnv } from '../env.ts';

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
          init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
        }

        const upstream = await fetch(upstreamUrl, init);
        const text = await upstream.text();
        res
          .status(upstream.status)
          .setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json')
          .send(text);
      } catch (err: any) {
        res.status(502).json({ error: err?.message || `AI proxy error (${targetBase})` });
      }
    };
  };

  router.use('/openai', createAiForwarder('https://api.openai.com', env.OPENAI_API_KEY));
  router.use('/deepseek', createAiForwarder('https://api.deepseek.com', env.DEEPSEEK_API_KEY));
  router.use(
    '/openrouter',
    createAiForwarder('https://openrouter.ai/api/v1', env.OPENROUTER_API_KEY, () => ({
      'HTTP-Referer': env.PUBLIC_APP_URL || 'https://souronai.com',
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

  // LeadOcean reverse proxy (x-api-key server injection)
  router.use('/leadocean', async (req, res) => {
    try {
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
      const upstream = await fetch(upstreamUrl, init);
      const text = await upstream.text();
      res.status(upstream.status).setHeader('Content-Type', 'application/json').send(text);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'LeadOcean proxy error' });
    }
  });

  // Reoon proxy (key query/body injection)
  router.use('/reoon', async (req, res) => {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const headerKey = req.headers['x-reoon-key'] as string | undefined;
      let key = headerKey && headerKey !== 'undefined' && headerKey !== 'null' ? headerKey : parsed.searchParams.get('key');
      if (!key || key === 'undefined' || key === 'null') key = env.REOON_API_KEY || '';
      if (key) parsed.searchParams.set('key', key);

      const upstreamUrl = `https://emailverifier.reoon.com/api${parsed.pathname}${parsed.search}`;
      if (req.method === 'GET') {
        const r = await fetch(upstreamUrl, { headers: { Accept: 'application/json' } });
        res.status(r.status).setHeader('Content-Type', 'application/json').send(await r.text());
        return;
      }
      const payload = { ...(req.body || {}) };
      if (!payload.key || payload.key === 'undefined' || payload.key === 'null') {
        payload.key = env.REOON_API_KEY || '';
      }
      const r = await fetch(upstreamUrl, {
        method: req.method,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload)
      });
      res.status(r.status).setHeader('Content-Type', 'application/json').send(await r.text());
    } catch (err: any) {
      res.status(502).json({ status: 'error', reason: err?.message || 'Reoon proxy error' });
    }
  });

  return router;
}
