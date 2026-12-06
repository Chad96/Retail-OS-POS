import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessContext } from '../../core/auth/auth.types.js';
import { recordAudit } from '../../core/audit/audit.js';
import { NotFoundError } from '../../core/errors/app-error.js';
import {
  insertSupplier,
  loadSupplier,
  loadSuppliers,
  patchSupplier,
  type SupplierRow,
} from './suppliers.repository.js';
import type {
  CreateSupplierBody,
  ListSuppliersQuery,
  SupplierDto,
  SupplierListDto,
  UpdateSupplierBody,
} from './suppliers.schema.js';

/** The two database handles every call needs. */
export interface Db {
  userDb: SupabaseClient;
  service: SupabaseClient;
}

function toDto(row: SupplierRow): SupplierDto {
  return {
    id: row.id,
    name: row.name,
    contactName: row.contact_name,
    phone: row.phone,
    email: row.email,
    vatNumber: row.vat_number,
    paymentTerms: row.payment_terms,
    notes: row.notes,
    isActive: row.is_active,
    createdAt: row.created_at,
  };
}

export async function listSuppliers(
  db: Db,
  business: BusinessContext,
  query: ListSuppliersQuery,
): Promise<SupplierListDto> {
  const { rows, total } = await loadSuppliers(db.userDb, business.businessId, query);
  return { items: rows.map(toDto), total, page: query.page, pageSize: query.pageSize };
}

export async function getSupplier(
  db: Db,
  business: BusinessContext,
  supplierId: string,
): Promise<SupplierDto> {
  const row = await loadSupplier(db.userDb, business.businessId, supplierId);
  if (!row) throw new NotFoundError('Supplier not found');
  return toDto(row);
}

export async function createSupplier(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  body: CreateSupplierBody,
): Promise<SupplierDto> {
  const row = await insertSupplier(db.service, business.businessId, body);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: 'supplier.created',
    entityType: 'supplier',
    entityId: row.id,
    metadata: { name: row.name },
  });
  return toDto(row);
}

export async function updateSupplier(
  db: Db,
  actorUserId: string,
  business: BusinessContext,
  supplierId: string,
  body: UpdateSupplierBody,
): Promise<void> {
  // Seen through the caller's own client first, so another business's supplier is "not found".
  const existing = await loadSupplier(db.userDb, business.businessId, supplierId);
  if (!existing) throw new NotFoundError('Supplier not found');
  await patchSupplier(db.service, business.businessId, supplierId, body);
  await recordAudit(db.service, {
    businessId: business.businessId,
    actorUserId,
    action: body.isActive === false ? 'supplier.archived' : 'supplier.updated',
    entityType: 'supplier',
    entityId: supplierId,
    metadata: { changed: Object.keys(body) },
  });
}
