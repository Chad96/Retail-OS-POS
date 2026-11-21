/** A user whose access token has been verified with Supabase Auth. */
export interface AuthUser {
  id: string;
  email: string | null;
}

/**
 * The caller's standing in ONE business, resolved on the server from the
 * database. Nothing in here comes from the request except the business id
 * the caller asked to work in - and that is only honoured if the caller has
 * an active membership there.
 */
export interface BusinessContext {
  businessId: string;
  membershipId: string;
  roleKey: string;
  permissions: ReadonlySet<string>;
  allBranches: boolean;
  branchIds: readonly string[];
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser;
    accessToken?: string;
    business?: BusinessContext;
  }
}
