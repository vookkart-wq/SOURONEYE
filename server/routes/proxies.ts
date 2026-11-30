import { Router } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { getServerEnv } from '../env.ts';

export function buildProxiesRouter(): Router {
  const env = getServerEnv();
  const router = Router();

  const createBearerProxy = (prefix: string, target: string, serverKey?: string) =>
    createProxyMiddleware({
      target,
      changeOrigin: true,
      secure: true,
      pathRewrite: { [`^/api${prefix}`]: '' },
      proxyTimeout: 120_000,
      timeout: 120_000,
      on: {
        proxyReq: (proxyReq, req: any) => {
          const clientAuth = req.headers['authorization'];
          const hasClientKey =
            typeof clientAuth === 'string' &&
            clientAuth.trim().length > 7 &&
            !clientAuth.includes('undefined') &&
            !clientAuth.includes('null');

          if (!hasClientKey && serverKey) {
            proxyReq.setHeader('authorization', `Bearer ${serverKey}`);
          }
          if (prefix === '/openrouter') {
            proxyReq.setHeader('http-referer', env.PUBLIC_APP_URL || 'https://souronai.com');
            proxyReq.setHeader('x-title', 'Souron Eye');
          }
          if (prefix.startsWith('/bitdeer')) {
            proxyReq.removeHeader('origin');
            proxyReq.removeHeader('referer');
            const rawKey = hasClientKey ? clientAuth.replace(/^Bearer\s+/i, '').trim() : serverKey;
            if (rawKey) {
              proxyReq.setHeader('authorization', `Bearer ${rawKey}`);
              proxyReq.setHeader('x-api-key', rawKey);
            }
          }
        }
      }
    });

  router.use('/openai', createBearerProxy('/openai', 'https://api.openai.com', env.OPENAI_API_KEY));
  router.use('/deepseek', createBearerProxy('/deepseek', 'https://api.deepseek.com', env.DEEPSEEK_API_KEY));
  router.use('/openrouter', createBearerProxy('/openrouter', 'https://openrouter.ai/api/v1', env.OPENROUTER_API_KEY));
  router.use('/bitdeer-inference', createBearerProxy('/bitdeer-inference', 'https://api-inference.bitdeer.ai', env.BITDEER_API_KEY));
  router.use('/bitdeer', createBearerProxy('/bitdeer', 'https://api-inference.bitdeer.ai', env.BITDEER_API_KEY));
  router.use('/deepinfra', createBearerProxy('/deepinfra', 'https://api.deepinfra.com', env.DEEPINFRA_API_KEY));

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
