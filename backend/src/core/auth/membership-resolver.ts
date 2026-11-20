import type { SupabaseClient } from '@supabase/supabase-js';
import { throwIfError } from '../db/db-errors.js';

export interface ResolvedMembership {
  membershipId: string;
  businessId: string;
  businessName: string;
  roleId: string;
  roleKey: string;
  roleName: string;
  permissions: string[];
  allBranches: boolean;
  branchIds: string[];
}

interface MembershipRow {
  id: string;
  business_id: string;
  role_id: string;
  all_branches: boolean;
}

/**
 * Loads a user's ACTIVE memberships (optionally only the one in
 * `businessId`) together with role, permissions and branch access.
 *
 * Runs with the service-role client but is always filtered by the VERIFIED
 * user id, never by anything the browser claimed. Simple per-table queries
 * are used instead of embedded selects so the result does not depend on
 * PostgREST relationship detection over composite foreign keys.
 */
export async function resolveMemberships(
  service: SupabaseClient,
  userId: string,
  businessId?: string,
): Promise<ResolvedMembership[]> {
  let query = service
    .from('memberships')
    .select('id, business_id, role_id, all_branches')
    .eq('user_id', userId)
    .eq('status', 'active');
  if (businessId) {
    query = query.eq('business_id', businessId);
  }
  const { data, error } = await query;
  throwIfError(error);

  const memberships = (data ?? []) as MembershipRow[];
  if (memberships.length === 0) {
    return [];
  }

  const roleIds = [...new Set(memberships.map((m) => m.role_id))];
  const businessIds = [...new Set(memberships.map((m) => m.business_id))];
  const restrictedIds = memberships.filter((m) => !m.all_branches).map((m) => m.id);

  const [roles, businesses, permissions, branches] = await Promise.all([
    service.from('roles').select('id, key, name').in('id', roleIds),
    service.from('businesses').select('id, name').in('id', businessIds),
    service.from('role_permissions').select('role_id, permission_key').in('role_id', roleIds),
    restrictedIds.length > 0
      ? service
          .from('membership_branches')
          .select('membership_id, branch_id')
          .in('membership_id', restrictedIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  throwIfError(roles.error);
  throwIfError(businesses.error);
  throwIfError(permissions.error);
  throwIfError(branches.error);

  const roleById = new Map(
    ((roles.data ?? []) as Array<{ id: string; key: string; name: string }>).map((r) => [r.id, r]),
  );
  const businessById = new Map(
    ((businesses.data ?? []) as Array<{ id: string; name: string }>).map((b) => [b.id, b]),
  );

  return memberships.map((m) => {
    const role = roleById.get(m.role_id);
    const business = businessById.get(m.business_id);
    return {
      membershipId: m.id,
      businessId: m.business_id,
      businessName: business?.name ?? '',
      roleId: m.role_id,
      roleKey: role?.key ?? '',
      roleName: role?.name ?? '',
      permissions: ((permissions.data ?? []) as Array<{ role_id: string; permission_key: string }>)
        .filter((p) => p.role_id === m.role_id)
        .map((p) => p.permission_key)
        .sort(),
      allBranches: m.all_branches,
      branchIds: ((branches.data ?? []) as Array<{ membership_id: string; branch_id: string }>)
        .filter((b) => b.membership_id === m.id)
        .map((b) => b.branch_id),
    };
  });
}
