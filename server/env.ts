import fs from 'fs';
import path from 'path';
import { z } from 'zod';

function loadEnvFile(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../.env'),
    '/var/www/souroneye/.env'
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const text = fs.readFileSync(p, 'utf-8');
        for (const line of text.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const idx = trimmed.indexOf('=');
          if (idx > 0) {
            const k = trimmed.slice(0, idx).trim();
            const v = trimmed.slice(idx + 1).trim();
            if (!process.env[k]) {
              process.env[k] = v;
            }
          }
        }
        break;
      }
    } catch (e) {
      console.warn('[env] Failed to read .env from', p, e);
    }
  }
}

const optionalSecret = z.preprocess(
  (v) => (typeof v === 'string' && !v.trim() ? undefined : v),
  z.string().min(1).optional()
);

const serverEnvSchema = z.object({
  VITE_SUPABASE_URL: z.string().url('VITE_SUPABASE_URL must be a valid URL'),
  VITE_SUPABASE_ANON_KEY: z.string().min(1, 'VITE_SUPABASE_ANON_KEY is required'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(80, 'SUPABASE_SERVICE_ROLE_KEY is required'),
  DATABASE_URL: optionalSecret,
  TAM_UPLOAD_DIR: z.string().default('/var/lib/souroneye/uploads'),
  HR_SESSION_SECRET: z.string().min(32, 'HR_SESSION_SECRET must be at least 32 characters'),
  HR_OPS_TOKEN: optionalSecret,
  API_PORT: z.string().default('4000'),
  AUTO_RADAR_WORKER_ENABLED: z.string().default('true'),
  WORKER_CONCURRENCY: z.string().default('50'),
  STAGE2_JOB_CONCURRENCY: z.string().default('8'),
  STAGE2_ROSTER_CONCURRENCY: z.string().default('3'),
  PUBLIC_APP_URL: z.string().url().optional(),
  DATAIMPULSE_PROXY: z
    .string()
    .min(1, 'DATAIMPULSE_PROXY is required')
    .refine((v) => v.includes('@'), 'DATAIMPULSE_PROXY must include credentials'),
  JEV_API_KEY: optionalSecret,
  OPENAI_API_KEY: z.string().min(1, 'OPENAI_API_KEY is required'),
  LEADOCEAN_API_KEY: optionalSecret,
  REOON_API_KEY: optionalSecret,
  TINYFISH_API_KEY: optionalSecret,
  DEEPSEEK_API_KEY: optionalSecret,
  OPENROUTER_API_KEY: optionalSecret,
  BITDEER_API_KEY: optionalSecret,
  DEEPINFRA_API_KEY: optionalSecret
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cachedEnv: ServerEnv | null = null;

export function getServerEnv(): ServerEnv {
  if (cachedEnv) return cachedEnv;
  loadEnvFile();
  const parsed = serverEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    console.error(`[env] Invalid server configuration:\n${details}`);
    process.exit(1);
  }
  cachedEnv = parsed.data;
  return cachedEnv;
}
