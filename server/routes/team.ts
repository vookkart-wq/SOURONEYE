import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getServerEnv } from '../env.ts';
import { getServiceSupabase } from '../db.ts';
import { requireSuperAdmin, type AuthedRequest } from '../auth.ts';

export const teamRouter = Router();

function appUrl(reqOrigin?: string): string {
  const configured = getServerEnv().PUBLIC_APP_URL;
  if (configured) return configured.trim().replace(/\/+$/, '');
  return (reqOrigin || 'http://localhost:3000').replace(/\/+$/, '');
}

function randomPassword(): string {
  return crypto.randomBytes(24).toString('base64url');
}

async function generateSetPasswordLink(email: string, origin?: string): Promise<string | null> {
  const supabase = getServiceSupabase();
  const { data, error } = await supabase.auth.admin.generateLink({
    type: 'recovery',
    email,
    options: { redirectTo: `${appUrl(origin)}/?invite=1` }
  });
  if (error || !data?.properties?.action_link) {
    console.error('[TeamAPI] generateLink failed:', error?.message);
    return null;
  }
  return data.properties.action_link;
}

const InviteSchema = z.object({
  clientId: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string().min(1),
  role: z.enum(['agency_admin', 'recruiter', 'hiring_manager']),
  initialPassword: z.string().min(8).optional().or(z.literal(''))
});

teamRouter.post('/team/invite', requireSuperAdmin, async (req: AuthedRequest, res) => {
  const parsed = InviteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invite payload' });
    return;
  }

  const { clientId, fullName, role, initialPassword } = parsed.data;
  const email = parsed.data.email.trim().toLowerCase();
  const supabase = getServiceSupabase();

  const { data: existing } = await supabase
    .from('client_users')
    .select('id')
    .eq('email', email)
    .maybeSingle();
  if (existing) {
    res.status(409).json({ error: `A user with email "${email}" already exists.` });
    return;
  }

  let authUserId: string | null = null;
  const { data: created, error: createErr } = await supabase.auth.admin.createUser({
    email,
    email_confirm: true,
    password: initialPassword || randomPassword()
  });

  if (createErr) {
    const { data: list } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
    const found = list?.users?.find((u) => (u.email || '').toLowerCase() === email);
    if (!found) {
      res.status(502).json({ error: 'Could not create the login account.' });
      return;
    }
    authUserId = found.id;
  } else {
    authUserId = created?.user?.id || null;
  }

  if (!authUserId) {
    res.status(502).json({ error: 'Failed to provision auth user.' });
    return;
  }

  const { data: row, error: insertErr } = await supabase
    .from('client_users')
    .insert({
      client_id: clientId,
      email,
      full_name: fullName.trim(),
      role,
      auth_user_id: authUserId,
      status: initialPassword ? 'active' : 'invited'
    })
    .select()
    .single();

  if (insertErr || !row) {
    res.status(502).json({ error: 'Could not save team member record.' });
    return;
  }

  const inviteUrl = initialPassword
    ? null
    : await generateSetPasswordLink(email, req.headers.origin as string | undefined);

  res.json({ success: true, inviteUrl, user: row });
});

teamRouter.post('/team/reissue', requireSuperAdmin, async (req: AuthedRequest, res) => {
  const userId = String(req.body?.userId || '').trim();
  if (!userId) {
    res.status(400).json({ error: 'userId is required' });
    return;
  }

  const supabase = getServiceSupabase();
  const { data: row } = await supabase.from('client_users').select('*').eq('id', userId).maybeSingle();
  if (!row) {
    res.status(404).json({ error: 'Team member not found' });
    return;
  }

  let authUserId = row.auth_user_id;
  if (!authUserId) {
    const { data: created } = await supabase.auth.admin.createUser({
      email: row.email,
      email_confirm: true,
      password: randomPassword()
    });
    authUserId = created?.user?.id || null;
    if (!authUserId) {
      const { data: list } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
      authUserId = list?.users?.find((u) => (u.email || '').toLowerCase() === row.email)?.id || null;
    }
    if (authUserId) {
      await supabase.from('client_users').update({ auth_user_id: authUserId }).eq('id', row.id);
    }
  }

  const inviteUrl = await generateSetPasswordLink(row.email, req.headers.origin as string | undefined);
  if (!inviteUrl) {
    res.status(502).json({ error: 'Could not generate invite link' });
    return;
  }

  await supabase.from('client_users').update({ status: 'invited' }).eq('id', row.id);
  res.json({ success: true, inviteUrl });
});

teamRouter.delete('/team/member/:id', requireSuperAdmin, async (req, res) => {
  const memberId = String(req.params.id || '').trim();
  const supabase = getServiceSupabase();
  const { data: row } = await supabase
    .from('client_users')
    .select('id, role, auth_user_id')
    .eq('id', memberId)
    .maybeSingle();

  if (!row) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }
  if (row.role === 'super_admin') {
    res.status(403).json({ error: 'Cannot delete a Super Admin account' });
    return;
  }

  await supabase.from('client_users').delete().eq('id', memberId);
  if (row.auth_user_id) {
    await supabase.auth.admin.deleteUser(row.auth_user_id).catch(() => {});
  }
  res.json({ success: true });
});

teamRouter.post('/clients', requireSuperAdmin, async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Agency workspace name is required' });
    return;
  }
  const baseSlug = (req.body?.slug || name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

  const supabase = getServiceSupabase();
  const { data, error } = await supabase
    .from('clients')
    .insert({ name, slug: `${baseSlug}-${Math.random().toString(36).slice(2, 6)}` })
    .select()
    .single();

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  res.json({ success: true, client: data });
});

teamRouter.delete('/clients/:id', requireSuperAdmin, async (req, res) => {
  const clientId = String(req.params.id || '').trim();
  const supabase = getServiceSupabase();
  const { error } = await supabase.from('clients').delete().eq('id', clientId);
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  res.json({ success: true });
});
