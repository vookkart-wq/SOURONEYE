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

  it('neutralizes CSV formula injection prefixes cleanly', async () => {
    const { sanitizeCsvCell } = await import('../server/services/exportService.ts');
    expect(sanitizeCsvCell('=CMD|calc!A0')).toBe("'=CMD|calc!A0");
    expect(sanitizeCsvCell('+1-555-0100')).toBe("'+1-555-0100");
    expect(sanitizeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(sanitizeCsvCell('-5')).toBe("'-5");
    expect(sanitizeCsvCell('Normal Title')).toBe('Normal Title');
    expect(sanitizeCsvCell(null)).toBe('');
  });

  it('computes dynamic radar lookback windows across downtime gaps', async () => {
    const { computeLookbackWindowSec } = await import('../server/services/radarEngine.ts');
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    const thirtySixHoursAgo = new Date(Date.now() - 36 * 3600_000).toISOString();
    const fourDaysAgo = new Date(Date.now() - 4 * 86400_000).toISOString();
    const twelveDaysAgo = new Date(Date.now() - 12 * 86400_000).toISOString();

    expect(computeLookbackWindowSec(twoHoursAgo, 4)).toBe(86400);
    expect(computeLookbackWindowSec(thirtySixHoursAgo, 4)).toBe(172800);
    expect(computeLookbackWindowSec(fourDaysAgo, 24)).toBe(604800);
    expect(computeLookbackWindowSec(twelveDaysAgo, 24)).toBe(2592000);
  });

  it('builds and parses TypeSafe JEV System One job classification payloads', async () => {
    const { buildJevClassificationPayload, parseClassificationResponse } = await import(
      '../server/services/openaiDecisions.ts'
    );
    const payload = buildJevClassificationPayload('Senior Mechanical Engineer - Boston');
    expect(payload.model).toBe('jev-latest');
    expect(payload.state).toContain('Senior Mechanical Engineer');
    expect(payload.questions.seniority_level.type).toBe('choice');
    expect(Array.isArray(payload.questions.min_years_experience.criteria)).toBe(true);

    const parsed = parseClassificationResponse(
      JSON.stringify({
        model: 'jev-1.14.0',
        answers: {
          seniority_level: { type: 'choice', choice: 'Mid-Senior level', confidence: 0.96 },
          employment_type: { type: 'choice', choice: 'Full-time', confidence: 1.0 },
          workplace_type: { type: 'choice', choice: 'On-site', confidence: 0.92 },
          department: { type: 'choice', choice: 'Engineering & IT', confidence: 0.98 },
          country_region: { type: 'choice', choice: 'United States', confidence: 1.0 },
          min_years_experience: { type: 'score', score: 2.0, confidence: 0.9 }
        }
      }),
      'typesafe_jev'
    );
    expect(parsed?.seniority_level).toBe('Mid-Senior level');
    expect(parsed?.min_years_experience).toBe(3);
    expect(parsed?.raw?.provider).toBe('typesafe_jev');
  });
});
