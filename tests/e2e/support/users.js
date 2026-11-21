import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { BACKEND_URL, localSupabase } from './stack.js';

export const PASSWORD = 'Correct-horse-9';

const authOptions = { auth: { persistSession: false, autoRefreshToken: false } };

/** A unique address per call so parallel tests never collide. */
export const uniqueEmail = (label) => `${label}-${randomUUID().slice(0, 8)}@example.test`;

/**
 * Creates a confirmed account directly in the local auth database (fast and
 * independent of the sign-up screen, which has its own tests) and signs it in
 * to obtain an API token.
 */
export async function provisionUser(label, { fullName } = {}) {
  const stack = localSupabase();
  const email = uniqueEmail(label);
  const name = fullName ?? `Test ${label}`;

  const admin = createClient(stack.url, stack.serviceKey, authOptions);
  const created = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: name },
  });
  if (created.error) throw new Error(`createUser failed: ${created.error.message}`);

  const anon = createClient(stack.url, stack.anonKey, authOptions);
  const signedIn = await anon.auth.signInWithPassword({ email, password: PASSWORD });
  if (signedIn.error) throw new Error(`signIn failed: ${signedIn.error.message}`);

  return {
    id: created.data.user.id,
    email,
    password: PASSWORD,
    fullName: name,
    token: signedIn.data.session.access_token,
  };
}

/** Calls the real backend API as `user` (optionally inside `businessId`). */
export async function api(user, method, path, { body, businessId } = {}) {
  const response = await fetch(`${BACKEND_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${user.token}`,
      ...(businessId ? { 'X-Business-Id': businessId } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : undefined;
  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status} ${text}`);
  }
  return json;
}

/** A signed-up user who already owns a business with one branch. */
export async function provisionOwner(label, { businessName } = {}) {
  const user = await provisionUser(label);
  const name = businessName ?? `${label} Traders ${randomUUID().slice(0, 4)}`;
  const { businessId } = await api(user, 'POST', '/v1/businesses', {
    body: { name, branchName: 'Main branch', branchCode: 'MAIN' },
  });
  return { ...user, businessId, businessName: name };
}
