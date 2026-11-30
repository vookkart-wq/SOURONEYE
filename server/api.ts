import express from 'express';
import { getServerEnv } from './env.ts';
import {
  handleSessionCheck,
  handleSessionLogin,
  handleSessionLogout,
  requireApiAuth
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

// Parse JSON bodies for internal API routes (skip streaming proxy paths so http-proxy-middleware receives raw body)
app.use((req, res, next) => {
  const skipPrefixes = ['/api/openai', '/api/deepseek', '/api/openrouter', '/api/bitdeer', '/api/deepinfra'];
  if (skipPrefixes.some((p) => req.path.startsWith(p))) {
    next();
    return;
  }
  express.json({ limit: '15mb' })(req, res, next);
});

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

app.get('/api/admin/ai-portals/status', (_req, res) => {
  const mask = (key?: string) => {
    if (!key || key.length < 8) return '';
    return `${key.slice(0, 4)}••••••••••••••••••••${key.slice(-4)}`;
  };
  res.json({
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

// ─── Authenticated API Gate ──────────────────────────────────────────────────
app.use('/api', requireApiAuth);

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
  app.listen(port, () => {
    console.log(`[SouronEye API] Listening on http://0.0.0.0:${port}`);
  });
}
