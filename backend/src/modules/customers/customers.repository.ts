import type { SupabaseClient } from '@supabase/supabase-js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import type {
  CreateCustomerBody,
  CustomerHistoryQuery,
  CustomerSummaryDto,
  ListCustomersQuery,
  UpdateCustomerBody,
} from './customers.schema.js';

export interface CustomerRow {
  id: string;
  name: string;
  phone: string | null;
  is_active: boolean;
  marketing_consent: boolean;
  marketing_consent_at: string | null;
  anonymised_at: string | null;
  loyalty_enrolled_at: string | null;
  loyalty_points: number;
  version: number;
  created_at: string;
}

export interface CustomerDetailsRow {
  customer_id: string;
  email: string | null;
  vat_number: string | null;
  address: string | null;
  notes: string | null;
}

const COLUMNS =
  'id, name, phone, is_active, marketing_consent, marketing_consent_at, anonymised_at, loyalty_enrolled_at, loyalty_points, version, created_at';
const DETAIL_COLUMNS = 'customer_id, email, vat_number, address, notes';

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Customers, A to Z (Row Level Security applies). */
export async function loadCustomers(
  userDb: SupabaseClient,
  businessId: string,
  query: ListCustomersQuery,
): Promise<{ rows: CustomerRow[]; total: number }> {
  let request = userDb
    .from('customers')
    .select(COLUMNS, { count: 'exact' })
    .eq('business_id', businessId)
    .order('name')
    .order('id')
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  if (query.status !== 'all') request = request.eq('is_active', query.status === 'active');
  if (query.query) {
    const like = `%${escapeLike(query.query)}%`;
    const digits = query.query.replace(/\D/g, '');
    request = request.or(
      digits.length >= 3 ? `name.ilike.${like},phone.ilike.%${digits}%` : `name.ilike.${like}`,
    );
  }
  const { data, error, count } = await request;
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as CustomerRow[], total: count ?? 0 };
}

export async function loadCustomer(
  userDb: SupabaseClient,
  businessId: string,
  customerId: string,
): Promise<CustomerRow | null> {
  const { data, error } = await userDb
    .from('customers')
    .select(COLUMNS)
    .eq('business_id', businessId)
    .eq('id', customerId)
    .maybeSingle();
  throwIfError(error);
  return (data as CustomerRow | null) ?? null;
}

/** Empty for people without customers.manage: Row Level Security hides it. */
export async function loadCustomerDetails(
  userDb: SupabaseClient,
  businessId: string,
  customerId: string,
): Promise<CustomerDetailsRow | null> {
  const { data, error } = await userDb
    .from('customer_details')
    .select(DETAIL_COLUMNS)
    .eq('business_id', businessId)
    .eq('customer_id', customerId)
    .maybeSingle();
  throwIfError(error);
  return (data as CustomerDetailsRow | null) ?? null;
}

export async function rpcCustomerSummary(
  service: SupabaseClient,
  actorUserId: string,
  businessId: string,
  customerId: string,
): Promise<CustomerSummaryDto> {
  const { data, error } = await service.rpc('customer_summary', {
    p_actor: actorUserId,
    p_business_id: businessId,
    p_customer_id: customerId,
  });
  throwIfError(error);
  const r = data as {
    visits: number;
    spentCents: number | string;
    refundedCents: number | string;
    lastVisitAt: string | null;
  };
  return {
    visits: Number(r.visits),
    spentCents: Number(r.spentCents),
    refundedCents: Number(r.refundedCents),
    lastVisitAt: r.lastVisitAt,
  };
}

export async function insertCustomer(
  service: SupabaseClient,
  businessId: string,
  actorUserId: string,
  body: CreateCustomerBody,
): Promise<CustomerRow> {
  const consent = body.marketingConsent === true;
  const { data, error } = await service
    .from('customers')
    .insert({
      business_id: businessId,
      name: body.name,
      phone: body.phone ?? null,
      marketing_consent: consent,
      marketing_consent_at: consent ? new Date().toISOString() : null,
      marketing_consent_by: consent ? actorUserId : null,
      created_by: actorUserId,
    })
    .select(COLUMNS)
    .single();
  throwIfError(error);
  const row = data as CustomerRow;
  if (body.email || body.vatNumber || body.address || body.notes) {
    const details = await service.from('customer_details').insert({
      customer_id: row.id,
      business_id: businessId,
      email: body.email ?? null,
      vat_number: body.vatNumber ?? null,
      address: body.address ?? null,
      notes: body.notes ?? null,
    });
    throwIfError(details.error);
  }
  return row;
}

/** Applies an edit if `version` is still current. Returns false when someone else changed it first. */
export async function patchCustomer(
  service: SupabaseClient,
  businessId: string,
  actorUserId: string,
  customerId: string,
  body: UpdateCustomerBody,
  current: CustomerRow,
): Promise<boolean> {
  const patch: Record<string, unknown> = {
    version: current.version + 1,
    updated_at: new Date().toISOString(),
  };
  if (body.name !== undefined) patch.name = body.name;
  if (body.phone !== undefined) patch.phone = body.phone;
  if (body.isActive !== undefined) patch.is_active = body.isActive;
  if (body.marketingConsent !== undefined && body.marketingConsent !== current.marketing_consent) {
    patch.marketing_consent = body.marketingConsent;
    patch.marketing_consent_at = body.marketingConsent ? new Date().toISOString() : null;
    patch.marketing_consent_by = body.marketingConsent ? actorUserId : null;
  }
  const { data, error } = await service
    .from('customers')
    .update(patch)
    .eq('business_id', businessId)
    .eq('id', customerId)
    .eq('version', body.version)
    .select('id');
  throwIfError(error);
  if ((data ?? []).length === 0) return false;

  const detailPatch: Record<string, unknown> = {};
  if (body.email !== undefined) detailPatch.email = body.email;
  if (body.vatNumber !== undefined) detailPatch.vat_number = body.vatNumber;
  if (body.address !== undefined) detailPatch.address = body.address;
  if (body.notes !== undefined) detailPatch.notes = body.notes;
  if (Object.keys(detailPatch).length > 0) {
    const details = await service
      .from('customer_details')
      .upsert(
        { customer_id: customerId, business_id: businessId, ...detailPatch },
        { onConflict: 'customer_id' },
      );
    throwIfError(details.error);
  }
  return true;
}

/** Blanks every personal field and freezes the customer. Sales and totals are untouched. */
export async function anonymiseCustomer(
  service: SupabaseClient,
  businessId: string,
  customerId: string,
): Promise<void> {
  const details = await service
    .from('customer_details')
    .update({ email: null, vat_number: null, address: null, notes: null })
    .eq('business_id', businessId)
    .eq('customer_id', customerId);
  throwIfError(details.error);
  const { error } = await service
    .from('customers')
    .update({
      name: 'Anonymised customer',
      phone: null,
      is_active: false,
      marketing_consent: false,
      marketing_consent_at: null,
      marketing_consent_by: null,
      loyalty_enrolled_at: null,
      loyalty_enrolled_by: null,
      loyalty_points: 0,
      anonymised_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('business_id', businessId)
    .eq('id', customerId);
  throwIfError(error);
}

export interface PurchaseRow {
  sale_id: string;
  invoice_number: string;
  branch_id: string;
  created_at: string;
  item_count: number;
  total_cents: number | string;
}

/** A customer's sales, newest first. Needs customers.manage (Row Level Security). */
export async function loadCustomerPurchases(
  userDb: SupabaseClient,
  businessId: string,
  customerId: string,
  query: CustomerHistoryQuery,
): Promise<{ rows: PurchaseRow[]; total: number }> {
  const links = await userDb
    .from('sale_customers')
    .select('sale_id', { count: 'exact' })
    .eq('business_id', businessId)
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false })
    .order('sale_id')
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  const past = pastTheEnd(links.error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(links.error);
  const ids = ((links.data ?? []) as Array<{ sale_id: string }>).map((l) => l.sale_id);
  if (ids.length === 0) return { rows: [], total: links.count ?? 0 };
  const sales = await userDb
    .from('sales')
    .select('id, invoice_number, branch_id, created_at, item_count, total_cents')
    .eq('business_id', businessId)
    .in('id', ids);
  throwIfError(sales.error);
  const byId = new Map(
    ((sales.data ?? []) as Array<PurchaseRow & { id: string }>).map((s) => [s.id, s]),
  );
  const rows = ids.flatMap((id) => {
    const s = byId.get(id);
    return s ? [{ ...s, sale_id: id }] : [];
  });
  return { rows, total: links.count ?? 0 };
}
