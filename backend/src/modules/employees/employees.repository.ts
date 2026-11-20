import type { SupabaseClient } from '@supabase/supabase-js';
import { throwIfError } from '../../core/db/db-errors.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import type { InvitationDto, MemberDto, RoleDto, UpdateMemberBody } from './employees.schema.js';

interface MembershipRow {
  id: string;
  user_id: string;
  role_id: string;
  status: 'active' | 'disabled';
  all_branches: boolean;
  created_at: string;
}

interface InvitationRow {
  id: string;
  email: string;
  role_id: string;
  all_branches: boolean;
  branch_ids: string[];
  expires_at: string;
  created_at: string;
}

/**
 * All reads below go through the CALLER's client, so Row Level Security
 * independently limits them to what that person may see.
 */
export async function listMembers(
  userDb: SupabaseClient,
  businessId: string,
): Promise<MemberDto[]> {
  const { data, error } = await userDb
    .from('memberships')
    .select('id, user_id, role_id, status, all_branches, created_at')
    .eq('business_id', businessId)
    .order('created_at')
    .limit(500);
  throwIfError(error);

  const memberships = (data ?? []) as MembershipRow[];
  if (memberships.length === 0) {
    return [];
  }

  const [profiles, roles, branches] = await Promise.all([
    userDb
      .from('profiles')
      .select('id, email, full_name')
      .in(
        'id',
        memberships.map((m) => m.user_id),
      ),
    userDb.from('roles').select('id, key, name').eq('business_id', businessId),
    userDb
      .from('membership_branches')
      .select('membership_id, branch_id')
      .in(
        'membership_id',
        memberships.map((m) => m.id),
      ),
  ]);
  throwIfError(profiles.error);
  throwIfError(roles.error);
  throwIfError(branches.error);

  const profileById = new Map(
    ((profiles.data ?? []) as Array<{ id: string; email: string | null; full_name: string }>).map(
      (p) => [p.id, p],
    ),
  );
  const roleById = new Map(
    ((roles.data ?? []) as Array<{ id: string; key: string; name: string }>).map((r) => [r.id, r]),
  );
  const branchRows = (branches.data ?? []) as Array<{ membership_id: string; branch_id: string }>;

  return memberships.map((m) => {
    const role = roleById.get(m.role_id);
    const profile = profileById.get(m.user_id);
    return {
      id: m.id,
      userId: m.user_id,
      email: profile?.email ?? null,
      fullName: profile?.full_name ?? '',
      role: { id: m.role_id, key: role?.key ?? '', name: role?.name ?? '' },
      status: m.status,
      allBranches: m.all_branches,
      branchIds: branchRows.filter((b) => b.membership_id === m.id).map((b) => b.branch_id),
      joinedAt: m.created_at,
    };
  });
}

export async function listRoles(userDb: SupabaseClient, businessId: string): Promise<RoleDto[]> {
  const { data, error } = await userDb
    .from('roles')
    .select('id, key, name, is_system')
    .eq('business_id', businessId)
    .order('name');
  throwIfError(error);

  const roles = (data ?? []) as Array<{
    id: string;
    key: string;
    name: string;
    is_system: boolean;
  }>;
  if (roles.length === 0) {
    return [];
  }

  const permissions = await userDb
    .from('role_permissions')
    .select('role_id, permission_key')
    .in(
      'role_id',
      roles.map((r) => r.id),
    );
  throwIfError(permissions.error);
  const rows = (permissions.data ?? []) as Array<{ role_id: string; permission_key: string }>;

  return roles.map((r) => ({
    id: r.id,
    key: r.key,
    name: r.name,
    isSystem: r.is_system,
    permissions: rows
      .filter((p) => p.role_id === r.id)
      .map((p) => p.permission_key)
      .sort(),
  }));
}

export async function listPendingInvitations(
  userDb: SupabaseClient,
  businessId: string,
): Promise<InvitationDto[]> {
  const { data, error } = await userDb
    .from('invitations')
    .select('id, email, role_id, all_branches, branch_ids, expires_at, created_at')
    .eq('business_id', businessId)
    .is('accepted_at', null)
    .is('revoked_at', null)
    .order('created_at', { ascending: false })
    .limit(200);
  throwIfError(error);

  const now = Date.now();
  return ((data ?? []) as InvitationRow[]).map((row) => ({
    id: row.id,
    email: row.email,
    roleId: row.role_id,
    allBranches: row.all_branches,
    branchIds: row.branch_ids,
    status: new Date(row.expires_at).getTime() <= now ? 'expired' : 'pending',
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  }));
}

export async function rpcUpdateMembership(
  service: SupabaseClient,
  args: { actorUserId: string; businessId: string; membershipId: string; body: UpdateMemberBody },
): Promise<void> {
  const { error } = await service.rpc('update_membership', {
    p_actor: args.actorUserId,
    p_business_id: args.businessId,
    p_membership_id: args.membershipId,
    p_role_id: args.body.roleId ?? null,
    p_status: args.body.status ?? null,
    p_all_branches: args.body.allBranches ?? null,
    p_branch_ids: args.body.branchIds ?? null,
  });
  throwIfError(error);
}

export async function rpcCreateInvitation(
  service: SupabaseClient,
  args: {
    actorUserId: string;
    businessId: string;
    email: string;
    roleId: string;
    allBranches: boolean;
    branchIds: string[];
    tokenHash: string;
    expiresAt: Date;
  },
): Promise<string> {
  const { data, error } = await service.rpc('create_invitation', {
    p_actor: args.actorUserId,
    p_business_id: args.businessId,
    p_email: args.email,
    p_role_id: args.roleId,
    p_all_branches: args.allBranches,
    p_branch_ids: args.branchIds,
    p_token_hash: args.tokenHash,
    p_expires_at: args.expiresAt.toISOString(),
  });
  throwIfError(error);
  return data as string;
}

/** Marks a still-pending invitation of THIS business as revoked. */
export async function revokeInvitation(
  service: SupabaseClient,
  businessId: string,
  invitationId: string,
): Promise<{ email: string }> {
  const { data, error } = await service
    .from('invitations')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', invitationId)
    .eq('business_id', businessId)
    .is('accepted_at', null)
    .is('revoked_at', null)
    .select('email')
    .maybeSingle();
  throwIfError(error);
  if (!data) {
    throw new NotFoundError('Invitation not found');
  }
  return data as { email: string };
}

export async function rpcAcceptInvitation(
  service: SupabaseClient,
  userId: string,
  tokenHash: string,
): Promise<string> {
  const { data, error } = await service.rpc('accept_invitation', {
    p_user_id: userId,
    p_token_hash: tokenHash,
  });
  throwIfError(error);
  return data as string;
}
