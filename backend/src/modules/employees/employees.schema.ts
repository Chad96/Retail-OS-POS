import { z } from 'zod';

export const memberParams = z.object({ membershipId: z.uuid() });
export const invitationParams = z.object({ invitationId: z.uuid() });

export const updateMemberBody = z
  .object({
    roleId: z.uuid().optional(),
    status: z.enum(['active', 'disabled']).optional(),
    allBranches: z.boolean().optional(),
    branchIds: z.array(z.uuid()).max(200).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update');

export const inviteBody = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
    roleId: z.uuid(),
    allBranches: z.boolean().default(false),
    branchIds: z.array(z.uuid()).max(200).default([]),
  })
  .strict();

export const acceptInvitationBody = z
  .object({ token: z.string().trim().min(20).max(200) })
  .strict();

export type UpdateMemberBody = z.infer<typeof updateMemberBody>;
export type InviteBody = z.infer<typeof inviteBody>;

export interface MemberDto {
  id: string;
  userId: string;
  email: string | null;
  fullName: string;
  role: { id: string; key: string; name: string };
  status: 'active' | 'disabled';
  allBranches: boolean;
  branchIds: string[];
  joinedAt: string;
}

export interface RoleDto {
  id: string;
  key: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
}

export interface InvitationDto {
  id: string;
  email: string;
  roleId: string;
  allBranches: boolean;
  branchIds: string[];
  status: 'pending' | 'expired';
  expiresAt: string;
  createdAt: string;
}
