import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveMemberships } from '../../core/auth/membership-resolver.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import { findProfile } from './me.repository.js';

export interface MeResponse {
  user: { id: string; email: string | null; fullName: string };
  memberships: Array<{
    businessId: string;
    businessName: string;
    role: { id: string; key: string; name: string };
    permissions: string[];
    allBranches: boolean;
    branchIds: string[];
  }>;
}

/** The signed-in user's profile and every business they can work in. */
export async function getMe(service: SupabaseClient, userId: string): Promise<MeResponse> {
  const [profile, memberships] = await Promise.all([
    findProfile(service, userId),
    resolveMemberships(service, userId),
  ]);
  if (!profile) {
    throw new NotFoundError('Profile not found');
  }

  return {
    user: { id: profile.id, email: profile.email, fullName: profile.full_name },
    memberships: memberships.map((m) => ({
      businessId: m.businessId,
      businessName: m.businessName,
      role: { id: m.roleId, key: m.roleKey, name: m.roleName },
      permissions: m.permissions,
      allBranches: m.allBranches,
      branchIds: m.branchIds,
    })),
  };
}
