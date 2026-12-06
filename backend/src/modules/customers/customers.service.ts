import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { recordAudit } from '../../core/audit/audit.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../core/errors/app-error.js';
import { rpcCustomerLoyalty } from '../loyalty/loyalty.repository.js';
import { loadBranchNames } from '../sales/sales.repository.js';
import {
  anonymiseCustomer,
  insertCustomer,
  loadCustomer,
  loadCustomerDetails,
  loadCustomerPurchases,
  loadCustomers,
  patchCustomer,
  rpcCustomerSummary,
  type CustomerRow,
} from './customers.repository.js';
import type {
  CreateCustomerBody,
  CustomerDetailDto,
  CustomerDto,
  CustomerHistoryDto,
  CustomerHistoryQuery,
  CustomerListDto,
  ListCustomersQuery,
  UpdateCustomerBody,
} from './customers.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

const canManage = (business: BusinessContext) => business.permissions.has('customers.manage');

function toDto(row: CustomerRow): CustomerDto {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    isActive: row.is_active,
    anonymised: row.anonymised_at !== null,
    loyaltyEnrolled: row.loyalty_enrolled_at !== null,
    loyaltyPoints: row.loyalty_points,
    createdAt: row.created_at,
  };
}

export async function listCustomers(
  db: Db,
  business: BusinessContext,
  query: ListCustomersQuery,
): Promise<CustomerListDto> {
  const { rows, total } = await loadCustomers(db.userDb, business.businessId, query);
  return { items: rows.map(toDto), total, page: query.page, pageSize: query.pageSize };
}

/** The customer with whatever the caller may see: details, notes and history need customers.manage. */
export async function getCustomer(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  customerId: string,
): Promise<CustomerDetailDto> {
  const row = await loadCustomer(db.userDb, business.businessId, customerId);
  if (!row) throw new NotFoundError('Customer not found');
  const manage = canManage(business);
  const [details, summary] = manage
    ? await Promise.all([
        loadCustomerDetails(db.userDb, business.businessId, customerId),
        rpcCustomerSummary(db.service, actorUserId, business.businessId, customerId),
      ])
    : [null, null];
  return {
    ...toDto(row),
    version: row.version,
    email: details?.email ?? null,
    vatNumber: details?.vat_number ?? null,
    address: details?.address ?? null,
    notes: details?.notes ?? null,
    marketingConsent: row.marketing_consent,
    marketingConsentAt: row.marketing_consent_at,
    summary,
  };
}

export async function createCustomer(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: CreateCustomerBody,
): Promise<CustomerDetailDto> {
  // A cashier adds someone at the till with a name and phone; the rest is for managers.
  if ((body.email || body.vatNumber || body.address || body.notes) && !canManage(business)) {
    throw new ForbiddenError('Only an owner or manager can record those customer details');
  }
  const row = await insertCustomer(db.service, business.businessId, actorUserId, body);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'customer.created',
    entityType: 'customer',
    entityId: row.id,
    metadata: { marketing_consent: row.marketing_consent },
  });
  return getCustomer(db, actorUserId, business, row.id);
}

export async function updateCustomer(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  customerId: string,
  body: UpdateCustomerBody,
): Promise<CustomerDetailDto> {
  const current = await loadCustomer(db.userDb, business.businessId, customerId);
  if (!current) throw new NotFoundError('Customer not found');
  if (current.anonymised_at) throw new ConflictError('This customer has been anonymised');
  if (current.version !== body.version) {
    throw new ConflictError('Someone else changed this customer. Reload it and try again.');
  }
  const ok = await patchCustomer(
    db.service,
    business.businessId,
    actorUserId,
    customerId,
    body,
    current,
  );
  if (!ok) throw new ConflictError('Someone else changed this customer. Reload it and try again.');
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: body.isActive === false ? 'customer.archived' : 'customer.updated',
    entityType: 'customer',
    entityId: customerId,
    // Field names only: never the personal data itself.
    metadata: { changed: Object.keys(body).filter((key) => key !== 'version') },
  });
  return getCustomer(db, actorUserId, business, customerId);
}

/** POPIA erasure: personal fields are blanked and the customer frozen; sales stay. */
export async function anonymise(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  customerId: string,
): Promise<CustomerDetailDto> {
  const current = await loadCustomer(db.userDb, business.businessId, customerId);
  if (!current) throw new NotFoundError('Customer not found');
  if (current.anonymised_at) throw new ConflictError('This customer has already been anonymised');
  // Anyone in the loyalty programme leaves it first, so their points are forfeited in the ledger.
  if (current.loyalty_enrolled_at) {
    await rpcCustomerLoyalty(
      db.service,
      'leave_loyalty',
      actorUserId,
      business.businessId,
      customerId,
    );
  }
  await anonymiseCustomer(db.service, business.businessId, customerId);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'customer.anonymised',
    entityType: 'customer',
    entityId: customerId,
  });
  return getCustomer(db, actorUserId, business, customerId);
}

export async function customerHistory(
  db: Db,
  business: BusinessContext,
  customerId: string,
  query: CustomerHistoryQuery,
): Promise<CustomerHistoryDto> {
  const row = await loadCustomer(db.userDb, business.businessId, customerId);
  if (!row) throw new NotFoundError('Customer not found');
  const { rows, total } = await loadCustomerPurchases(
    db.userDb,
    business.businessId,
    customerId,
    query,
  );
  const branches = await loadBranchNames(db.service, business.businessId, [
    ...new Set(rows.map((r) => r.branch_id)),
  ]);
  return {
    items: rows.map((r) => ({
      saleId: r.sale_id,
      invoiceNumber: r.invoice_number,
      branch: { id: r.branch_id, name: branches.get(r.branch_id) ?? '' },
      createdAt: r.created_at,
      itemCount: r.item_count,
      totalCents: Number(r.total_cents),
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}
