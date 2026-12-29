import crypto from 'crypto';
import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { getServerEnv } from '../env.ts';
import { getServiceSupabase } from '../db.ts';
import { requireSuperAdmin, invalidateUserAuthCache, type AuthedRequest } from '../auth.ts';

export const teamRouter = Router();

function appUrl(reqOrigin?: string): string {
  const configured = getServerEnv().PUBLIC_APP_URL;
  if (configured) return configured.trim().replace(/\/+$/, '');
  return (reqOrigin || 'http://localhost:3000').replace(/\/+$/, '');
}

function randomPassword(): string {
  return crypto.randomBytes(24).toString('base64url');
}

function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function formatClientResponse(row: any) {
  if (!row) return row;
  const aiSettings = row.ai_settings && typeof row.ai_settings === 'object' ? row.ai_settings : {};
  return {
    ...row,
    ingestion_settings: aiSettings.ingestion_settings ?? row.ingestion_settings ?? null
  };
}

function requireTeamManager(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (req.authUser.role === 'super_admin') {
    next();
    return;
  }
  if (req.authUser.role === 'agency_admin') {
    if (!req.authUser.clientId) {
      res.status(403).json({ error: 'Agency Admin account is not linked to a workspace' });
      return;
    }
    next();
    return;
  }
  res.status(403).json({ error: 'Super Admin or Agency Admin access required' });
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

teamRouter.post('/team/invite', requireTeamManager, async (req: AuthedRequest, res) => {
  const parsed = InviteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invite payload' });
    return;
  }

  const { clientId, fullName, role, initialPassword } = parsed.data;
  const isSuperAdmin = req.authUser?.role === 'super_admin';

  if (!isSuperAdmin) {
    if (clientId !== req.authUser?.clientId) {
      res.status(403).json({ error: 'Agency Admins can only invite members to their own workspace.' });
      return;
    }
    if (role !== 'recruiter' && role !== 'hiring_manager') {
      res.status(403).json({ error: 'Agency Admins can only invite Recruiter or Hiring Manager roles.' });
      return;
    }
  }

  const email = parsed.data.email.trim().toLowerCase();
  const supabase = getServiceSupabase();

  const { data: clientRow } = await supabase
    .from('clients')
    .select('id')
    .eq('id', clientId)
    .maybeSingle();
  if (!clientRow) {
    res.status(404).json({ error: 'Target client workspace not found.' });
    return;
  }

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

teamRouter.post('/team/reissue', requireTeamManager, async (req: AuthedRequest, res) => {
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

  if (row.role === 'super_admin') {
    res.status(403).json({ error: 'Cannot reissue invite link for a Super Admin account' });
    return;
  }

  if (req.authUser?.role !== 'super_admin') {
    if (row.client_id !== req.authUser?.clientId) {
      res.status(403).json({ error: 'Cannot reissue invite link for a member outside your workspace' });
      return;
    }
    if (row.role === 'agency_admin') {
      res.status(403).json({ error: 'Only Super Admins can manage Agency Admin accounts' });
      return;
    }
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
  invalidateUserAuthCache(row.id);
  res.json({ success: true, inviteUrl });
});

teamRouter.delete('/team/member/:id', requireTeamManager, async (req: AuthedRequest, res) => {
  const memberId = String(req.params.id || '').trim();
  const supabase = getServiceSupabase();
  const { data: row } = await supabase
    .from('client_users')
    .select('id, role, client_id, auth_user_id')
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

  if (req.authUser?.role !== 'super_admin') {
    if (row.client_id !== req.authUser?.clientId) {
      res.status(403).json({ error: 'Cannot delete a member outside your workspace' });
      return;
    }
    if (row.role === 'agency_admin' || row.id === req.authUser?.sub) {
      res.status(403).json({ error: 'Only Super Admins can delete Agency Admin accounts' });
      return;
    }
  }

  await supabase.from('client_users').delete().eq('id', memberId);
  invalidateUserAuthCache(memberId);
  if (row.auth_user_id) {
    await supabase.auth.admin.deleteUser(row.auth_user_id).catch(() => {});
  }
  res.json({ success: true });
});

const IngestionSettingsSchema = z
  .object({
    maxContactsPerCompany: z.number().int().min(1).max(10000).optional(),
    filterMode: z.enum(['exclude', 'include', 'none']).optional(),
    excludedSeniorities: z.array(z.string()).optional(),
    includedSeniorities: z.array(z.string()).optional(),
    excludeSeniorities: z.array(z.string()).optional(),
    includeSeniorities: z.array(z.string()).optional()
  })
  .passthrough();

const ClientCreateSchema = z.object({
  name: z.string().trim().min(1, 'Agency workspace name is required'),
  slug: z.string().trim().optional(),
  ai_settings: z.record(z.any()).optional(),
  ingestion_settings: IngestionSettingsSchema.optional()
});

const ClientUpdateSchema = z
  .object({
    name: z.string().trim().min(1, 'Agency workspace name cannot be empty').optional(),
    slug: z.string().trim().min(1, 'Slug cannot be empty').optional(),
    ai_settings: z.record(z.any()).optional(),
    ingestion_settings: IngestionSettingsSchema.optional()
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.slug !== undefined ||
      v.ai_settings !== undefined ||
      v.ingestion_settings !== undefined,
    { message: 'At least one field to update is required' }
  );

teamRouter.get('/clients', async (req: AuthedRequest, res) => {
  const supabase = getServiceSupabase();
  let query = supabase
    .from('clients')
    .select('id, name, slug, ai_provider, ai_model, ai_settings, monitored_people_count, monitored_companies_count, monitored_people_last_synced_at, created_at')
    .order('name', { ascending: true });

  if (req.authUser?.role !== 'super_admin') {
    if (!req.authUser?.clientId) {
      res.json({ clients: [] });
      return;
    }
    query = query.eq('id', req.authUser.clientId);
  }

  const { data, error } = await query;
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  res.json({ clients: (data || []).map(formatClientResponse) });
});

teamRouter.post('/clients', requireSuperAdmin, async (req, res) => {
  const parsed = ClientCreateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid client payload' });
    return;
  }

  const { name, slug: rawSlug, ai_settings, ingestion_settings } = parsed.data;
  const supabase = getServiceSupabase();

  let slug: string;
  if (rawSlug !== undefined && rawSlug !== '') {
    slug = normalizeSlug(rawSlug);
    if (!slug) {
      res.status(400).json({ error: 'Slug must contain alphanumeric characters' });
      return;
    }
    const { data: existingSlug } = await supabase
      .from('clients')
      .select('id')
      .eq('slug', slug)
      .maybeSingle();
    if (existingSlug) {
      res.status(409).json({ error: `An agency with slug "${slug}" already exists.` });
      return;
    }
  } else {
    const baseSlug = normalizeSlug(name) || 'agency';
    slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;
  }

  const insertPayload: Record<string, any> = { name, slug };
  if (ai_settings !== undefined || ingestion_settings !== undefined) {
    insertPayload.ai_settings = {
      ...(ai_settings || {}),
      ...(ingestion_settings !== undefined ? { ingestion_settings } : {})
    };
  }

  const { data, error } = await supabase
    .from('clients')
    .insert(insertPayload)
    .select()
    .single();

  if (error) {
    const statusCode = error.code === '23505' ? 409 : 500;
    res.status(statusCode).json({ error: error.message });
    return;
  }
  res.json({ success: true, client: formatClientResponse(data) });
});

teamRouter.patch('/clients/:id', requireSuperAdmin, async (req, res) => {
  const clientId = String(req.params.id || '').trim();
  if (!clientId) {
    res.status(400).json({ error: 'Client ID is required' });
    return;
  }

  const parsed = ClientUpdateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload' });
    return;
  }

  const supabase = getServiceSupabase();
  const { data: existing, error: fetchErr } = await supabase
    .from('clients')
    .select('*')
    .eq('id', clientId)
    .maybeSingle();

  if (fetchErr) {
    res.status(500).json({ error: fetchErr.message });
    return;
  }
  if (!existing) {
    res.status(404).json({ error: 'Client workspace not found' });
    return;
  }

  const { name, slug: rawSlug, ai_settings, ingestion_settings } = parsed.data;
  const updatePayload: Record<string, any> = {};

  if (name !== undefined) {
    updatePayload.name = name;
  }

  if (rawSlug !== undefined) {
    const cleanSlug = normalizeSlug(rawSlug);
    if (!cleanSlug) {
      res.status(400).json({ error: 'Slug must contain alphanumeric characters' });
      return;
    }
    const { data: conflict } = await supabase
      .from('clients')
      .select('id')
      .eq('slug', cleanSlug)
      .neq('id', clientId)
      .maybeSingle();
    if (conflict) {
      res.status(409).json({ error: `Slug "${cleanSlug}" is already in use.` });
      return;
    }
    updatePayload.slug = cleanSlug;
  }

  if (ai_settings !== undefined || ingestion_settings !== undefined) {
    const currentAiSettings =
      existing.ai_settings && typeof existing.ai_settings === 'object' ? { ...existing.ai_settings } : {};
    const mergedAiSettings =
      ai_settings !== undefined ? { ...currentAiSettings, ...ai_settings } : currentAiSettings;
    if (ingestion_settings !== undefined) {
      mergedAiSettings.ingestion_settings = ingestion_settings;
    }
    updatePayload.ai_settings = mergedAiSettings;
  }

  const { data: updated, error: updateErr } = await supabase
    .from('clients')
    .update(updatePayload)
    .eq('id', clientId)
    .select()
    .single();

  if (updateErr) {
    const statusCode = updateErr.code === '23505' ? 409 : 500;
    res.status(statusCode).json({ error: updateErr.message });
    return;
  }

  res.json({ success: true, client: formatClientResponse(updated) });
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
