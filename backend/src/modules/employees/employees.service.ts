import type { SupabaseClient } from '@supabase/supabase-js';
import { recordAudit } from '../../core/audit/audit.js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { generateToken, hashToken } from '../../core/security/tokens.js';
import {
  listMembers,
  listPendingInvitations,
  listRoles,
  revokeInvitation,
  rpcAcceptInvitation,
  rpcCreateInvitation,
  rpcUpdateMembership,
} from './employees.repository.js';
import type { InviteBody, UpdateMemberBody } from './employees.schema.js';

export const INVITATION_TTL_DAYS = 7;

export const getMembers = (userDb: SupabaseClient, business: BusinessContext) =>
  listMembers(userDb, business.businessId);

export const getRoles = (userDb: SupabaseClient, business: BusinessContext) =>
  listRoles(userDb, business.businessId);

export const getInvitations = (userDb: SupabaseClient, business: BusinessContext) =>
  listPendingInvitations(userDb, business.businessId);

/** Authority, last-owner and own-account rules are enforced in the SQL function. */
export function updateMember(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  membershipId: string,
  body: UpdateMemberBody,
): Promise<void> {
  return rpcUpdateMembership(service, {
    actorUserId,
    businessId: business.businessId,
    membershipId,
    body,
  });
}

/**
 * Creates an invitation and returns the one-time token. The token is shown to
 * the inviter once (to copy into a message) and only its hash is stored.
 */
export async function inviteEmployee(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  body: InviteBody,
  now: Date = new Date(),
) {
  const token = generateToken();
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);

  const id = await rpcCreateInvitation(service, {
    actorUserId,
    businessId: business.businessId,
    email: body.email,
    roleId: body.roleId,
    allBranches: body.allBranches,
    branchIds: body.branchIds,
    tokenHash: hashToken(token),
    expiresAt,
  });

  return { id, token, expiresAt: expiresAt.toISOString() };
}

export async function cancelInvitation(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  invitationId: string,
): Promise<void> {
  const { email } = await revokeInvitation(service, business.businessId, invitationId);
  await recordAudit(service, {
    businessId: business.businessId,
    actorUserId,
    action: 'invitation.revoked',
    entityType: 'invitation',
    entityId: invitationId,
    metadata: { email },
  });
}

export async function acceptInvitation(
  service: SupabaseClient,
  userId: string,
  token: string,
): Promise<{ businessId: string }> {
  const businessId = await rpcAcceptInvitation(service, userId, hashToken(token));
  return { businessId };
}
