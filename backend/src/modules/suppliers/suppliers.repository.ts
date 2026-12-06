import type { SupabaseClient } from '@supabase/supabase-js';
import { pastTheEnd, throwIfError } from '../../core/db/db-errors.js';
import type {
  CreateSupplierBody,
  ListSuppliersQuery,
  UpdateSupplierBody,
} from './suppliers.schema.js';

export interface SupplierRow {
  id: string;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  vat_number: string | null;
  payment_terms: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
}

const COLUMNS =
  'id, name, contact_name, phone, email, vat_number, payment_terms, notes, is_active, created_at';

/** Escapes the characters LIKE treats specially, so the text is matched literally. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Suppliers, A to Z (Row Level Security applies). */
export async function loadSuppliers(
  userDb: SupabaseClient,
  businessId: string,
  query: ListSuppliersQuery,
): Promise<{ rows: SupplierRow[]; total: number }> {
  let request = userDb
    .from('suppliers')
    .select(COLUMNS, { count: 'exact' })
    .eq('business_id', businessId)
    .order('name')
    .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
  if (query.status !== 'all') request = request.eq('is_active', query.status === 'active');
  if (query.query) {
    const like = `%${escapeLike(query.query)}%`;
    request = request.or(`name.ilike.${like},contact_name.ilike.${like}`);
  }
  const { data, error, count } = await request;
  const past = pastTheEnd(error);
  if (past !== null) return { rows: [], total: past };
  throwIfError(error);
  return { rows: (data ?? []) as SupplierRow[], total: count ?? 0 };
}

export async function loadSupplier(
  userDb: SupabaseClient,
  businessId: string,
  supplierId: string,
): Promise<SupplierRow | null> {
  const { data, error } = await userDb
    .from('suppliers')
    .select(COLUMNS)
    .eq('business_id', businessId)
    .eq('id', supplierId)
    .maybeSingle();
  throwIfError(error);
  return (data as SupplierRow | null) ?? null;
}

export async function insertSupplier(
  service: SupabaseClient,
  businessId: string,
  body: CreateSupplierBody,
): Promise<SupplierRow> {
  const { data, error } = await service
    .from('suppliers')
    .insert({
      business_id: businessId,
      name: body.name,
      contact_name: body.contactName ?? null,
      phone: body.phone ?? null,
      email: body.email ?? null,
      vat_number: body.vatNumber ?? null,
      payment_terms: body.paymentTerms ?? null,
      notes: body.notes ?? null,
    })
    .select(COLUMNS)
    .single();
  throwIfError(error);
  return data as SupplierRow;
}

export async function patchSupplier(
  service: SupabaseClient,
  businessId: string,
  supplierId: string,
  body: UpdateSupplierBody,
): Promise<void> {
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (body.name !== undefined) patch.name = body.name;
  if (body.contactName !== undefined) patch.contact_name = body.contactName;
  if (body.phone !== undefined) patch.phone = body.phone;
  if (body.email !== undefined) patch.email = body.email;
  if (body.vatNumber !== undefined) patch.vat_number = body.vatNumber;
  if (body.paymentTerms !== undefined) patch.payment_terms = body.paymentTerms;
  if (body.notes !== undefined) patch.notes = body.notes;
  if (body.isActive !== undefined) patch.is_active = body.isActive;
  const { error } = await service
    .from('suppliers')
    .update(patch)
    .eq('business_id', businessId)
    .eq('id', supplierId);
  throwIfError(error);
}
