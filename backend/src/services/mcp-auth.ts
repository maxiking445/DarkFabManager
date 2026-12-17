// MCP callers prove their authority with a bearer token. There is no anonymous access.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const CLIENT_TOKEN_VARIABLE = 'DARKFAB_MCP_TOKEN';
export const ADMIN_TOKEN_VARIABLE = 'DARKFAB_MCP_ADMIN_TOKEN';
const MINIMUM_LENGTH = 16;
const digest = (value: string) => createHash('sha256').update(value).digest();
const usable = (token: string | undefined): token is string => !!token && token.length >= MINIMUM_LENGTH;
const matches = (given: string, expected: string | undefined) => usable(expected) && timingSafeEqual(digest(given), digest(expected));

export type Scope = 'client' | 'admin';

/** The scope of `Authorization: Bearer <token>`, or undefined when the authority cannot be verified. */
export function authenticate(authorization: string | undefined, env: NodeJS.ProcessEnv = process.env): Scope | undefined {
  const given = /^Bearer (.+)$/i.exec(authorization || '')?.[1] || '';
  if (matches(given, env[ADMIN_TOKEN_VARIABLE])) return 'admin';
  if (matches(given, env[CLIENT_TOKEN_VARIABLE])) return 'client';
}

/**
 * Agents started by DarkFab inherit the client token from this process. Without a usable one a random token is
 * generated for this run. It must differ from the admin token, which agents must never receive.
 */
export function ensureClientToken(env: NodeJS.ProcessEnv = process.env) {
  const current = env[CLIENT_TOKEN_VARIABLE];
  if (!usable(current) || current === env[ADMIN_TOKEN_VARIABLE]) env[CLIENT_TOKEN_VARIABLE] = randomBytes(32).toString('hex');
}
