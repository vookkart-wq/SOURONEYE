import { describe, expect, it } from 'vitest';
import { pickBestReoonResult, type ReoonEmailResult } from '../server/services/emailVerifier';

const baseResult = (overrides: Partial<ReoonEmailResult>): ReoonEmailResult => ({
  email: 'test@example.com',
  status: 'invalid',
  is_safe_to_send: false,
  is_deliverable: false,
  is_catch_all: false,
  is_disposable: false,
  is_spamtrap: false,
  can_connect_smtp: true,
  mx_accepts_mail: true,
  ...overrides
});

describe('pickBestReoonResult', () => {
  it('returns verified for strict non-catch-all safe emails', () => {
    const res = pickBestReoonResult(
      [baseResult({ email: 'tao.chen@dexmate.ai', status: 'safe', is_safe_to_send: true, is_catch_all: false })],
      false
    );
    expect(res.winner?.email).toBe('tao.chen@dexmate.ai');
    expect(res.emailStatus).toBe('verified');
  });

  it('keeps Reoon safe+is_safe_to_send hits on catch-all domains labeled as catch_all', () => {
    const res = pickBestReoonResult(
      [
        baseResult({
          email: 'a.bhadani@kodytechnolab.com',
          status: 'catch_all',
          is_safe_to_send: false,
          is_catch_all: true
        }),
        baseResult({
          email: 'aastha.bhadani@kodytechnolab.com',
          status: 'safe',
          is_safe_to_send: true,
          is_catch_all: true
        })
      ],
      false
    );
    expect(res.winner?.email).toBe('aastha.bhadani@kodytechnolab.com');
    expect(res.emailStatus).toBe('catch_all');
    expect(res.isCatchAll).toBe(true);
  });

  it('still rejects ordinary catch-all guesses where is_safe_to_send is false', () => {
    const res = pickBestReoonResult(
      [
        baseResult({
          email: 'nir@bellboy.co',
          status: 'catch_all',
          is_safe_to_send: false,
          is_catch_all: true
        })
      ],
      false
    );
    expect(res.winner).toBeUndefined();
    expect(res.emailStatus).toBe('catch_all');
  });

  it('rejects disposable addresses even when marked safe', () => {
    const res = pickBestReoonResult(
      [
        baseResult({
          email: 'x@temp.com',
          status: 'safe',
          is_safe_to_send: true,
          is_catch_all: true,
          is_disposable: true
        })
      ],
      true
    );
    expect(res.winner).toBeUndefined();
  });
});
