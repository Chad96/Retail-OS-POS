import type { SupabaseClient } from '@supabase/supabase-js';
import { recordAudit } from '../../core/audit/audit.js';
import { resolveMemberships } from '../../core/auth/membership-resolver.js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { createBusinessWithOwner, findBusiness, updateBusiness } from './businesses.repository.js';
import type { BusinessDto, CreateBusinessBody, UpdateBusinessBody } from './businesses.schema.js';

export async function createBusiness(
  service: SupabaseClient,
  actorUserId: string,
  body: CreateBusinessBody,
) {
  const businessId = await createBusinessWithOwner(service, actorUserId, body);
  const [membership] = await resolveMemberships(service, actorUserId, businessId);
  return { businessId, membership };
}

export function getBusiness(
  userDb: SupabaseClient,
  business: BusinessContext,
): Promise<BusinessDto> {
  return findBusiness(userDb, business.businessId);
}

export async function patchBusiness(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  body: UpdateBusinessBody,
): Promise<BusinessDto> {
  const updated = await updateBusiness(service, business.businessId, body);
  await recordAudit(service, {
    businessId: business.businessId,
    actorUserId,
    action: 'business.updated',
    entityType: 'business',
    entityId: business.businessId,
    metadata: { fields: Object.keys(body) },
  });
  return updated;
}
