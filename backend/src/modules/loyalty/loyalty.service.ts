import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { recordAudit } from '../../core/audit/audit.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import { loadCustomer } from '../customers/customers.repository.js';
import { getCustomer } from '../customers/customers.service.js';
import { loadPersonNames } from '../sales/sales.repository.js';
import {
  insertReward,
  loadInvoiceNumbers,
  loadLedger,
  loadReward,
  loadRewards,
  loadSettings,
  patchReward,
  rpcAdjustLoyalty,
  rpcCustomerLoyalty,
  upsertSettings,
  type RewardRow,
} from './loyalty.repository.js';
import type {
  AdjustBody,
  CreateRewardBody,
  LedgerDto,
  LedgerQuery,
  LoyaltyDto,
  RewardDto,
  UpdateLoyaltySettingsBody,
  UpdateRewardBody,
} from './loyalty.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

const toReward = (row: RewardRow): RewardDto => ({
  id: row.id,
  name: row.name,
  pointsCost: row.points_cost,
  discountCents: Number(row.discount_cents),
  isActive: row.is_active,
});

/** Whether loyalty is on, the earning rate and the rewards (managers also see switched-off ones). */
export async function getLoyalty(db: Db, business: BusinessContext): Promise<LoyaltyDto> {
  const manage = business.permissions.has('loyalty.manage');
  const [settings, rewards] = await Promise.all([
    loadSettings(db.userDb, business.businessId),
    loadRewards(db.userDb, business.businessId, !manage),
  ]);
  return {
    enabled: settings?.enabled ?? false,
    pointsPerRand: settings?.points_per_rand ?? 1,
    rewards: rewards.map(toReward),
  };
}

export async function updateSettings(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: UpdateLoyaltySettingsBody,
): Promise<LoyaltyDto> {
  await upsertSettings(db.service, business.businessId, actorUserId, body);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'loyalty.settings_changed',
    entityType: 'loyalty',
    metadata: { enabled: body.enabled, points_per_rand: body.pointsPerRand },
  });
  return getLoyalty(db, business);
}

export async function createReward(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: CreateRewardBody,
): Promise<RewardDto> {
  const row = await insertReward(db.service, business.businessId, body);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'loyalty.reward_created',
    entityType: 'loyalty_reward',
    entityId: row.id,
    metadata: { points_cost: row.points_cost, discount_cents: Number(row.discount_cents) },
  });
  return toReward(row);
}

export async function updateReward(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  rewardId: string,
  body: UpdateRewardBody,
): Promise<RewardDto> {
  const existing = await loadReward(db.userDb, business.businessId, rewardId);
  if (!existing) throw new NotFoundError('Reward not found');
  await patchReward(db.service, business.businessId, rewardId, body);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'loyalty.reward_updated',
    entityType: 'loyalty_reward',
    entityId: rewardId,
    metadata: { changed: Object.keys(body) },
  });
  const row = await loadReward(db.userDb, business.businessId, rewardId);
  return toReward(row as RewardRow);
}

async function requireCustomer(db: Db, business: BusinessContext, customerId: string) {
  const row = await loadCustomer(db.userDb, business.businessId, customerId);
  if (!row) throw new NotFoundError('Customer not found');
  return row;
}

export async function enrol(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  customerId: string,
) {
  await requireCustomer(db, business, customerId);
  await rpcCustomerLoyalty(
    db.service,
    'enrol_loyalty',
    actorUserId,
    business.businessId,
    customerId,
  );
  return getCustomer(db, actorUserId, business, customerId);
}

export async function leave(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  customerId: string,
) {
  await requireCustomer(db, business, customerId);
  await rpcCustomerLoyalty(
    db.service,
    'leave_loyalty',
    actorUserId,
    business.businessId,
    customerId,
  );
  return getCustomer(db, actorUserId, business, customerId);
}

export async function adjust(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  customerId: string,
  body: AdjustBody,
) {
  await requireCustomer(db, business, customerId);
  await rpcAdjustLoyalty(
    db.service,
    actorUserId,
    business.businessId,
    customerId,
    body.points,
    body.reason,
  );
  return getCustomer(db, actorUserId, business, customerId);
}

export async function ledger(
  db: Db,
  business: BusinessContext,
  customerId: string,
  query: LedgerQuery,
): Promise<LedgerDto> {
  await requireCustomer(db, business, customerId);
  const { rows, total } = await loadLedger(db.userDb, business.businessId, customerId, query);
  const [invoices, people] = await Promise.all([
    loadInvoiceNumbers(db.userDb, business.businessId, [
      ...new Set(rows.flatMap((r) => (r.sale_id ? [r.sale_id] : []))),
    ]),
    loadPersonNames(db.userDb, [
      ...new Set(rows.flatMap((r) => (r.created_by ? [r.created_by] : []))),
    ]),
  ]);
  return {
    items: rows.map((r) => ({
      id: r.id,
      points: r.points,
      reason: r.reason,
      note: r.note,
      invoiceNumber: r.sale_id ? (invoices.get(r.sale_id) ?? null) : null,
      createdByName: r.created_by ? (people.get(r.created_by) ?? null) : null,
      createdAt: r.created_at,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}
