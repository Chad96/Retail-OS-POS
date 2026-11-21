import { createHash, randomBytes } from 'node:crypto';

/** 256-bit random URL-safe token (used for invitation links). */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * SHA-256 hex digest. Tokens are high-entropy random values, so a fast hash
 * is appropriate (unlike passwords, they cannot be brute-forced from a
 * database leak). Only the hash is ever stored.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
