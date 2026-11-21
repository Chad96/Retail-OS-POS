import type { SupabaseClient } from '@supabase/supabase-js';
import { throwIfError } from '../db/db-errors.js';

export interface AuditEntry {
  businessId: string;
  actorUserId: string;
  action: string;
  entityType: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Appends an entry to the immutable audit log (the table rejects UPDATE and
 * DELETE). Operations implemented as SQL functions write their own audit
 * rows in the same transaction; use this for changes made with plain table
 * writes. Never put secrets, tokens or full request bodies in `metadata`.
 */
export async function recordAudit(service: SupabaseClient, entry: AuditEntry): Promise<void> {
  const { error } = await service.from('audit_log').insert({
    business_id: entry.businessId,
    actor_user_id: entry.actorUserId,
    action: entry.action,
    entity_type: entry.entityType,
    entity_id: entry.entityId ?? null,
    metadata: entry.metadata ?? {},
  });
  throwIfError(error);
}
