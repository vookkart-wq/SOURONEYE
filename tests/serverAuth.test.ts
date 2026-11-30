import { beforeAll, describe, expect, it } from 'vitest';

beforeAll(() => {
  process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY = 'anon-key-test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 's'.repeat(100);
  process.env.HR_SESSION_SECRET = 'a'.repeat(64);
  process.env.DATAIMPULSE_PROXY = 'http://user:pass@gw.dataimpulse.com:823';
  process.env.OPENAI_API_KEY = 'sk-test-openai';
});

describe('server auth & proxy security', () => {
  it('signs and verifies HMAC session tokens and rejects tampered tokens', async () => {
    const { signSession, verifySession } = await import('../server/auth.ts');
    const token = signSession({
      sub: 'user-1',
      email: 'recruiter@agency.com',
      role: 'recruiter',
      clientId: 'client-1'
    });

    const verified = verifySession(token);
    expect(verified).not.toBeNull();
    expect(verified?.email).toBe('recruiter@agency.com');
    expect(verified?.role).toBe('recruiter');
    expect(verified?.clientId).toBe('client-1');

    // Tampering fails verification
    const tampered = token.slice(0, -2) + 'xx';
    expect(verifySession(tampered)).toBeNull();
  });

  it('enforces residential proxy host whitelist against open-proxy abuse', async () => {
    const { isAllowedProxyHost } = await import('../server/services/residentialProxy.ts');
    expect(isAllowedProxyHost('www.linkedin.com')).toBe(true);
    expect(isAllowedProxyHost('linkedin.com')).toBe(true);
    expect(isAllowedProxyHost('api.ipify.org')).toBe(true);
    expect(isAllowedProxyHost('www.bing.com')).toBe(true);
    expect(isAllowedProxyHost('evil.internal.local')).toBe(false);
    expect(isAllowedProxyHost('169.254.169.254')).toBe(false);
  });
});
