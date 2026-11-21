import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ForbiddenError, UnauthorizedError, ValidationError } from '../errors/app-error.js';
import type { AppContext } from '../context.js';
import type { AuthUser, BusinessContext } from './auth.types.js';
import { resolveMemberships } from './membership-resolver.js';

export const BUSINESS_HEADER = 'x-business-id';

const businessIdSchema = z.uuid();

/**
 * Fastify `preHandler` factories enforcing authentication and authorisation.
 *
 *  - `authenticate`: requires a valid Supabase access token. Sets
 *    `request.authUser` / `request.accessToken`.
 *  - `authorize(permission)`: additionally resolves the caller's standing in
 *    the business named by the `X-Business-Id` header and requires
 *    `permission`. The header is only a REQUEST to work in that business: it
 *    is honoured solely if the (verified) caller has an active membership
 *    there, and the role/permissions always come from the database.
 *
 * "Not a member" and "unknown business" produce the same 403, so a caller
 * cannot use this to discover which business ids exist.
 */
export function createAuthGuards(ctx: AppContext) {
  async function authenticate(request: FastifyRequest): Promise<AuthUser> {
    const header = request.headers.authorization;
    const match = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;
    if (!match?.[1]) {
      throw new UnauthorizedError();
    }

    // Throws ServiceUnavailableError (503) when the auth service itself is down,
    // so a temporary outage is never mistaken for an expired session.
    const user = await ctx.db.verifyAccessToken(match[1]);
    if (!user) {
      throw new UnauthorizedError('Your session is invalid or has expired');
    }

    request.authUser = user;
    request.accessToken = match[1];
    return user;
  }

  function authorize(permission: string) {
    return async function authorizeRequest(request: FastifyRequest): Promise<void> {
      const user = await authenticate(request);

      const rawBusinessId = request.headers[BUSINESS_HEADER];
      const parsed = businessIdSchema.safeParse(
        Array.isArray(rawBusinessId) ? undefined : rawBusinessId,
      );
      if (!parsed.success) {
        throw new ValidationError(`A valid ${BUSINESS_HEADER} header is required`);
      }

      const [membership] = await resolveMemberships(ctx.db.service, user.id, parsed.data);
      if (!membership || !membership.permissions.includes(permission)) {
        throw new ForbiddenError();
      }

      const business: BusinessContext = {
        businessId: membership.businessId,
        membershipId: membership.membershipId,
        roleKey: membership.roleKey,
        permissions: new Set(membership.permissions),
        allBranches: membership.allBranches,
        branchIds: membership.branchIds,
      };
      request.business = business;
    };
  }

  return { authenticate, authorize };
}

export type AuthGuards = ReturnType<typeof createAuthGuards>;

/** Narrowing helpers for handlers that sit behind the guards above. */
export function requireUser(request: FastifyRequest): AuthUser & { accessToken: string } {
  if (!request.authUser || !request.accessToken) {
    throw new UnauthorizedError();
  }
  return { ...request.authUser, accessToken: request.accessToken };
}

export function requireBusiness(request: FastifyRequest): BusinessContext {
  if (!request.business) {
    throw new ForbiddenError();
  }
  return request.business;
}
