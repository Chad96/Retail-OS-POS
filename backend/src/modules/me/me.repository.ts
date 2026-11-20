import type { SupabaseClient } from '@supabase/supabase-js';
import { throwIfError } from '../../core/db/db-errors.js';

export interface ProfileRow {
  id: string;
  email: string | null;
  full_name: string;
}

export async function findProfile(
  service: SupabaseClient,
  userId: string,
): Promise<ProfileRow | null> {
  const { data, error } = await service
    .from('profiles')
    .select('id, email, full_name')
    .eq('id', userId)
    .maybeSingle();
  throwIfError(error);
  return (data as ProfileRow | null) ?? null;
}
