// Bootstrap the initial Super Admin user in Supabase Auth + public.client_users.
// Usage: npx tsx scripts/bootstrap_admin.ts <email> <password> [fullName]
import { getServerEnv } from '../server/env.ts';
import { getServiceSupabase } from '../server/db.ts';

getServerEnv();
const [, , rawEmail, password, ...nameParts] = process.argv;
const email = (rawEmail || '').trim().toLowerCase();
const fullName = nameParts.join(' ').trim() || 'Platform Super Admin';

if (!email || !password || password.length < 8) {
  console.error('Usage: npx tsx scripts/bootstrap_admin.ts <email> <password(min 8 chars)> [fullName]');
  process.exit(1);
}

const supabase = getServiceSupabase();

async function run() {
  let authUserId: string | null = null;
  const { data: created, error: createErr } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true
  });

  if (createErr) {
    const { data: list } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
    const found = list?.users?.find((u) => (u.email || '').toLowerCase() === email);
    if (!found) throw createErr;
    authUserId = found.id;
    await supabase.auth.admin.updateUserById(authUserId, { password, email_confirm: true });
  } else {
    authUserId = created.user?.id || null;
  }

  if (!authUserId) throw new Error('Could not resolve authUserId');

  const { data: existingRow } = await supabase
    .from('client_users')
    .select('id')
    .eq('email', email)
    .maybeSingle();

  if (existingRow) {
    const { error } = await supabase
      .from('client_users')
      .update({
        auth_user_id: authUserId,
        role: 'super_admin',
        status: 'active',
        full_name: fullName
      })
      .eq('id', existingRow.id);
    if (error) throw error;
    console.log(`Updated existing super_admin account: ${email}`);
  } else {
    const { error } = await supabase.from('client_users').insert({
      client_id: null,
      auth_user_id: authUserId,
      email,
      full_name: fullName,
      role: 'super_admin',
      status: 'active'
    });
    if (error) throw error;
    console.log(`Created super_admin account: ${email}`);
  }
}

run().catch((err) => {
  console.error('Bootstrap failed:', err?.message || err);
  process.exit(1);
});
