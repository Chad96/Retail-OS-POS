import type { SupabaseClient } from '@supabase/supabase-js';
import { recordAudit } from '../../core/audit/audit.js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { ConflictError } from '../../core/errors/app-error.js';
import {
  countActiveBranchesExcept,
  insertBranch,
  listBranches,
  patchBranch,
} from './branches.repository.js';
import type { BranchDto, CreateBranchBody, UpdateBranchBody } from './branches.schema.js';

export function getBranches(
  userDb: SupabaseClient,
  business: BusinessContext,
): Promise<BranchDto[]> {
  return listBranches(userDb, business.businessId);
}

export async function createBranch(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  body: CreateBranchBody,
): Promise<BranchDto> {
  const branch = await insertBranch(service, business.businessId, body);
  await recordAudit(service, {
    businessId: business.businessId,
    actorUserId,
    action: 'branch.created',
    entityType: 'branch',
    entityId: branch.id,
    metadata: { code: branch.code, name: branch.name },
  });
  return branch;
}

export async function updateBranch(
  service: SupabaseClient,
  actorUserId: string,
  business: BusinessContext,
  branchId: string,
  body: UpdateBranchBody,
): Promise<BranchDto> {
  if (body.isActive === false) {
    const otherActive = await countActiveBranchesExcept(service, business.businessId, branchId);
    if (otherActive === 0) {
      throw new ConflictError('A business needs at least one active branch');
    }
  }

  const branch = await patchBranch(service, business.businessId, branchId, body);
  await recordAudit(service, {
    businessId: business.businessId,
    actorUserId,
    action: body.isActive === undefined ? 'branch.updated' : 'branch.status_changed',
    entityType: 'branch',
    entityId: branch.id,
    metadata: { fields: Object.keys(body), isActive: branch.isActive },
  });
  return branch;
}
