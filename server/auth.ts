import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { getServerEnv } from './env.ts';
import { getServiceSupabase } from './db.ts';
import type { UserRole } from '../shared/types.ts';

export const SESSION_COOKIE = 'se_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const VALID_ROLES = new Set<UserRole>(['super_admin', 'agency_admin', 'recruiter', 'hiring_manager']);

export interface SessionPayload {
  sub: string;
  email: string;
  role: UserRole;
  clientId: string | null;
  exp: number;
}

export interface AuthedRequest extends Request {
  authUser?: SessionPayload;
}

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function getClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function checkLoginRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 15) return false;
  entry.count++;
  return true;
}

export function signSession(payload: Omit<SessionPayload, 'exp'>): string {
  const body = Buffer.from(
    JSON.stringify({ ...payload, exp: Date.now() + SESSION_TTL_MS })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getServerEnv().HR_SESSION_SECRET)
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifySession(token?: string | null): SessionPayload | null {
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto
    .createHmac('sha256', getServerEnv().HR_SESSION_SECRET)
    .update(body)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8'));
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    if (!VALID_ROLES.has(parsed.role)) return null;
    return parsed as SessionPayload;
  } catch {
    return null;
  }
}

export function getSessionCookieFromRequest(req: Request): SessionPayload | null {
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  return verifySession(match ? decodeURIComponent(match[1]) : null);
}

function isSecureRequest(req: Request): boolean {
  return req.headers['x-forwarded-proto'] === 'https' || (req.socket as any)?.encrypted === true;
}

function setSessionCookie(res: Response, req: Request, token: string): void {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res: Response, req: Request): void {
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

// Short-lived cache for Bearer JWT verification so every API call stays fast
const jwtUserCache = new Map<string, { payload: SessionPayload; expiresAt: number }>();

async function verifyBearerSupabaseJwt(jwt: string): Promise<SessionPayload | null> {
  const cached = jwtUserCache.get(jwt);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.payload;
  }
  const supabase = getServiceSupabase();
  const { data: authData, error: authErr } = await supabase.auth.getUser(jwt);
  if (authErr || !authData?.user) return null;

  const { data: appUser, error: dbErr } = await supabase
    .from('client_users')
    .select('id, email, role, client_id, status')
    .eq('auth_user_id', authData.user.id)
    .maybeSingle();

  if (dbErr || !appUser || appUser.status !== 'active' || !VALID_ROLES.has(appUser.role)) {
    return null;
  }

  const payload: SessionPayload = {
    sub: appUser.id,
    email: appUser.email,
    role: appUser.role,
    clientId: appUser.client_id || null,
    exp: Date.now() + 60_000
  };
  jwtUserCache.set(jwt, { payload, expiresAt: Date.now() + 60_000 });
  return payload;
}

export async function resolveAuthFromRequest(req: Request): Promise<SessionPayload | null> {
  // 1. Check ops token for internal automation scripts
  const opsToken = getServerEnv().HR_OPS_TOKEN;
  const headerOps = req.headers['x-ops-token'];
  if (opsToken && typeof headerOps === 'string' && headerOps === opsToken) {
    return {
      sub: 'ops',
      email: 'ops@souroneye.local',
      role: 'super_admin',
      clientId: null,
      exp: Date.now() + 60_000
    };
  }

  // 2. Check HttpOnly HMAC cookie
  const cookieSession = getSessionCookieFromRequest(req);
  if (cookieSession) return cookieSession;

  // 3. Fallback: verify Supabase Bearer JWT directly (eliminates cookie/JWT drift)
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token && token !== 'undefined' && token !== 'null') {
      return await verifyBearerSupabaseJwt(token);
    }
  }

  return null;
}

export async function handleSessionLogin(req: Request, res: Response): Promise<void> {
  try {
    const ip = getClientIp(req);
    if (!checkLoginRateLimit(ip)) {
      res.status(429).json({ error: 'Too many login attempts. Please wait a minute and try again.' });
      return;
    }

    const { access_token, activate } = req.body || {};
    if (!access_token || typeof access_token !== 'string') {
      res.status(400).json({ error: 'access_token is required' });
      return;
    }

    const supabase = getServiceSupabase();
    const { data: authData, error: authErr } = await supabase.auth.getUser(access_token);
    if (authErr || !authData?.user) {
      res.status(401).json({ error: 'Invalid or expired authentication token' });
      return;
    }

    const { data: appUser, error: userErr } = await supabase
      .from('client_users')
      .select('id, email, full_name, role, client_id, status, avatar_url')
      .eq('auth_user_id', authData.user.id)
      .maybeSingle();

    if (userErr || !appUser) {
      res.status(403).json({ error: 'Account is not provisioned for Souron Eye access.' });
      return;
    }
    if (appUser.status === 'disabled') {
      res.status(403).json({ error: 'Account is disabled. Contact your administrator.' });
      return;
    }
    if (!VALID_ROLES.has(appUser.role)) {
      res.status(403).json({ error: 'Invalid account role.' });
      return;
    }

    if (activate === true && appUser.status === 'invited') {
      await supabase.from('client_users').update({ status: 'active' }).eq('id', appUser.id);
      appUser.status = 'active';
    }
    if (appUser.status !== 'active') {
      res.status(403).json({ error: 'Account invitation has not been activated yet.' });
      return;
    }

    const sessionPayload: Omit<SessionPayload, 'exp'> = {
      sub: appUser.id,
      email: appUser.email,
      role: appUser.role,
      clientId: appUser.client_id || null
    };
    const token = signSession(sessionPayload);
    setSessionCookie(res, req, token);

    res.json({
      success: true,
      user: {
        id: appUser.id,
        email: appUser.email,
        fullName: appUser.full_name || appUser.email,
        role: appUser.role,
        clientId: appUser.client_id || null,
        avatarUrl: appUser.avatar_url || undefined
      }
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Session login failed' });
  }
}

export function handleSessionLogout(req: Request, res: Response): void {
  clearSessionCookie(res, req);
  res.json({ success: true });
}

export async function handleSessionCheck(req: Request, res: Response): Promise<void> {
  const session = await resolveAuthFromRequest(req);
  if (!session) {
    res.status(401).json({ authenticated: false });
    return;
  }
  // Sliding cookie refresh
  if (getSessionCookieFromRequest(req)) {
    const refreshed = signSession({
      sub: session.sub,
      email: session.email,
      role: session.role,
      clientId: session.clientId
    });
    setSessionCookie(res, req, refreshed);
  }
  res.json({
    authenticated: true,
    user: {
      id: session.sub,
      email: session.email,
      role: session.role,
      clientId: session.clientId
    }
  });
}

export async function requireApiAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const session = await resolveAuthFromRequest(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  req.authUser = session;
  next();
}

export function requireSuperAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (req.authUser.role !== 'super_admin') {
    res.status(403).json({ error: 'Super Admin access required' });
    return;
  }
  next();
}

export function resolveScopedClientId(req: AuthedRequest, requestedClientId?: string | null): string | null {
  if (!req.authUser) return null;
  if (req.authUser.role === 'super_admin') {
    return requestedClientId && requestedClientId.trim() ? requestedClientId.trim() : null;
  }
  return req.authUser.clientId;
}
