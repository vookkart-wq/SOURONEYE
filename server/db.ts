import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getServerEnv } from './env.ts';

let serviceClient: SupabaseClient | null = null;

export function getServiceSupabase(): SupabaseClient {
  if (serviceClient) return serviceClient;
  const env = getServerEnv();
  serviceClient = createClient(env.VITE_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false
    }
  });
  return serviceClient;
}
