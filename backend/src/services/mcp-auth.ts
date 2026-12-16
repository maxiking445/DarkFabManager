import { createHash, timingSafeEqual } from 'node:crypto';

export const ADMIN_TOKEN_VARIABLE = 'DARKFAB_MCP_ADMIN_TOKEN';
const MINIMUM_LENGTH = 16;
const digest = (value: string) => createHash('sha256').update(value).digest();

/** True only for `Authorization: Bearer <configured admin token>`. Without a usable configured token nobody is an admin. */
export function hasAdminScope(authorization: string | undefined, env: NodeJS.ProcessEnv = process.env) {
  const expected = env[ADMIN_TOKEN_VARIABLE] || '';
  const given = /^Bearer (.+)$/i.exec(authorization || '')?.[1] || '';
  return expected.length >= MINIMUM_LENGTH && timingSafeEqual(digest(given), digest(expected));
}
