import { supabase } from '@/lib/supabase';
import type { AuthUser, UserRole } from '@shared/types';
import { apiFetch } from './apiClient';

const SESSION_CACHE_KEY = 'souroneye_auth_user_v2';

export function getCachedSessionUser(): AuthUser | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function setCachedSessionUser(user: AuthUser | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (user) localStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(user));
    else localStorage.removeItem(SESSION_CACHE_KEY);
  } catch {}
}

async function exchangeBackendSession(accessToken: string, activate = false): Promise<AuthUser> {
  const res = await fetch('/api/auth/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ access_token: accessToken, activate })
  });
  const data = await res.json();
  if (!res.ok || !data?.user) {
    throw new Error(data?.error || 'Could not establish server session');
  }

  let clientName: string | undefined;
  if (data.user.clientId) {
    const { data: cl } = await supabase
      .from('clients')
      .select('name')
      .eq('id', data.user.clientId)
      .maybeSingle();
    clientName = cl?.name;
  }

  const user: AuthUser = {
    id: data.user.id,
    email: data.user.email,
    fullName: data.user.fullName || data.user.email,
    role: data.user.role as UserRole,
    clientId: data.user.clientId || null,
    clientName,
    avatarUrl: data.user.avatarUrl
  };
  setCachedSessionUser(user);
  return user;
}

export async function authenticatedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  let res = await apiFetch(input, init);
  if (res.status === 401) {
    try {
      const { data: refreshed } = await supabase.auth.refreshSession();
      const token = refreshed.session?.access_token;
      if (token) {
        await exchangeBackendSession(token, false);
        res = await apiFetch(input, init);
      }
    } catch {
      // Surface original 401 cleanly
    }
  }
  return res;
}

export function initAuthSync(onUserChanged?: (user: AuthUser | null) => void): () => void {
  const {
    data: { subscription }
  } = supabase.auth.onAuthStateChange(async (event, session) => {
    if (
      session?.access_token &&
      (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED')
    ) {
      // Do not auto-login or unmount LoginView while setting a password via invite/recovery URL
      const href = typeof window !== 'undefined' ? window.location.href : '';
      const isInviteOrRecovery =
        href.includes('invite=1') || href.includes('type=recovery') || href.includes('type=invite');
      if (isInviteOrRecovery) return;

      try {
        const user = await exchangeBackendSession(session.access_token, false);
        onUserChanged?.(user);
      } catch {
        // Ignore background refresh error; explicit calls will handle auth state
      }
    } else if (event === 'SIGNED_OUT') {
      setCachedSessionUser(null);
      fetch('/api/auth/session', { method: 'DELETE', credentials: 'include' }).catch(() => {});
      onUserChanged?.(null);
    }
  });

  return () => {
    subscription.unsubscribe();
  };
}

export async function loginWithEmail(email: string, password: string): Promise<AuthUser> {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password
  });
  if (error || !data.session?.access_token) {
    throw new Error(error?.message || 'Invalid email or password');
  }
  return await exchangeBackendSession(data.session.access_token, false);
}

export async function restoreSession(): Promise<AuthUser | null> {
  try {
    const { data } = await supabase.auth.getSession();
    let token = data.session?.access_token;
    if (!token) {
      const { data: refreshed } = await supabase.auth.refreshSession().catch(() => ({ data: { session: null } }));
      token = refreshed.session?.access_token;
    }
    if (!token) {
      setCachedSessionUser(null);
      return null;
    }
    return await exchangeBackendSession(token, false);
  } catch {
    setCachedSessionUser(null);
    return null;
  }
}

export async function getInviteDetails(): Promise<{
  valid: boolean;
  email?: string;
  fullName?: string;
  role?: string;
  clientName?: string;
  error?: string;
}> {
  let session = null as any;
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data } = await supabase.auth.getSession();
    session = data.session;
    if (session?.user) break;
    await new Promise((r) => setTimeout(r, 450));
  }

  const user = session?.user;
  if (!user) {
    return { valid: false, error: 'Invitation link has expired or is invalid.' };
  }

  const { data: row } = await supabase
    .from('client_users')
    .select('email, full_name, role, status, clients(name)')
    .eq('auth_user_id', user.id)
    .maybeSingle();

  if (!row) {
    return { valid: false, error: 'Account is not provisioned in Souron Eye.' };
  }

  return {
    valid: true,
    email: row.email,
    fullName: row.full_name || undefined,
    role: row.role,
    clientName: (row.clients as any)?.name || undefined
  };
}

export async function acceptInviteAndSetPassword(newPassword: string): Promise<AuthUser> {
  const { error: updErr } = await supabase.auth.updateUser({ password: newPassword });
  if (updErr) throw new Error(updErr.message);

  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Missing active session after password update');

  return await exchangeBackendSession(token, true);
}

export async function logoutSession(): Promise<void> {
  try {
    await apiFetch('/api/auth/session', { method: 'DELETE' });
  } catch {}
  try {
    await supabase.auth.signOut();
  } catch {}
  setCachedSessionUser(null);
}
