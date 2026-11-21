import { apiRequest } from './client.js';

/**
 * Typed wrappers for the backend REST API (v1). Business-scoped calls send
 * `X-Business-Id` automatically; the server decides what the caller may do.
 *
 * @typedef {{ id: string, key: string, name: string }} RoleRef
 * @typedef {{
 *   businessId: string, businessName: string, role: RoleRef, permissions: string[],
 *   allBranches: boolean, branchIds: string[],
 * }} Membership
 * @typedef {{ user: { id: string, email: string | null, fullName: string }, memberships: Membership[] }} Me
 * @typedef {{ id: string, name: string, vatNumber: string | null, currencyCode: string, timezone: string }} Business
 * @typedef {{ id: string, name: string, code: string, address: string | null, phone: string | null, isActive: boolean }} Branch
 * @typedef {{
 *   id: string, userId: string, email: string | null, fullName: string, role: RoleRef,
 *   status: 'active' | 'disabled', allBranches: boolean, branchIds: string[], joinedAt: string,
 * }} Member
 * @typedef {{ id: string, key: string, name: string, isSystem: boolean, permissions: string[] }} Role
 * @typedef {{
 *   id: string, email: string, roleId: string, allBranches: boolean, branchIds: string[],
 *   status: 'pending' | 'expired', expiresAt: string, createdAt: string,
 * }} Invitation
 */

/** @returns {Promise<Me>} */
export const getMe = () => apiRequest('/v1/me', { auth: true });

/**
 * @param {{ name: string, vatNumber?: string, branchName: string, branchCode: string }} body
 * @returns {Promise<{ businessId: string }>}
 */
export const createBusiness = (body) =>
  apiRequest('/v1/businesses', { method: 'POST', auth: true, json: body });

/** @returns {Promise<Business>} */
export const getBusiness = () => apiRequest('/v1/business', { business: true });

/**
 * @param {{ name?: string, vatNumber?: string | null }} body
 * @returns {Promise<Business>}
 */
export const updateBusiness = (body) =>
  apiRequest('/v1/business', { method: 'PATCH', business: true, json: body });

/** @returns {Promise<Branch[]>} */
export const listBranches = () => apiRequest('/v1/branches', { business: true });

/**
 * @param {{ name: string, code: string, address?: string, phone?: string }} body
 * @returns {Promise<Branch>}
 */
export const createBranch = (body) =>
  apiRequest('/v1/branches', { method: 'POST', business: true, json: body });

/**
 * @param {string} branchId
 * @param {{ name?: string, address?: string | null, phone?: string | null, isActive?: boolean }} body
 * @returns {Promise<Branch>}
 */
export const updateBranch = (branchId, body) =>
  apiRequest(`/v1/branches/${encodeURIComponent(branchId)}`, {
    method: 'PATCH',
    business: true,
    json: body,
  });

/** @returns {Promise<Member[]>} */
export const listEmployees = () => apiRequest('/v1/employees', { business: true });

/**
 * @param {string} membershipId
 * @param {{ roleId?: string, status?: 'active' | 'disabled', allBranches?: boolean, branchIds?: string[] }} body
 */
export const updateEmployee = (membershipId, body) =>
  apiRequest(`/v1/employees/${encodeURIComponent(membershipId)}`, {
    method: 'PATCH',
    business: true,
    json: body,
  });

/** @returns {Promise<Role[]>} */
export const listRoles = () => apiRequest('/v1/roles', { business: true });

/** @returns {Promise<Invitation[]>} */
export const listInvitations = () => apiRequest('/v1/invitations', { business: true });

/**
 * @param {{ email: string, roleId: string, allBranches: boolean, branchIds: string[] }} body
 * @returns {Promise<{ id: string, token: string, expiresAt: string }>}
 */
export const createInvitation = (body) =>
  apiRequest('/v1/invitations', { method: 'POST', business: true, json: body });

/** @param {string} invitationId */
export const revokeInvitation = (invitationId) =>
  apiRequest(`/v1/invitations/${encodeURIComponent(invitationId)}`, {
    method: 'DELETE',
    business: true,
  });

/**
 * @param {string} token
 * @returns {Promise<{ businessId: string }>}
 */
export const acceptInvitation = (token) =>
  apiRequest('/v1/invitations/accept', { method: 'POST', auth: true, json: { token } });
