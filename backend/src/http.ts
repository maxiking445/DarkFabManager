import { resolve } from 'node:path';
import type { FastifyReply } from 'fastify';
import { managedRepoPath } from './repositories.ts';
import { ServiceError } from './services/errors.ts';

/** Sends the contract's `Error` body. */
export function bad(reply: FastifyReply, message: string, status = 400) {
  return reply.code(status).send({ error: message });
}

/** Runs a service operation and maps ServiceError to the contract's Error body. */
export async function respond(reply: FastifyReply, operation: () => unknown, status = 200) {
  try {
    return reply.code(status).send(await operation());
  } catch (error) {
    if (error instanceof ServiceError) return bad(reply, error.message, error.status);
    throw error;
  }
}

/** Numeric `:id` path parameter. */
export function params(req: any) { return Number(req.params.id); }

export function body(req: any) { return (req.body as any) || {}; }

/** True when the path is inside PROJECT_ROOT (or no root restriction is configured). */
export function allowedPath(path: string) {
  const root = resolve(process.env.PROJECT_ROOT || '/');
  const value = resolve(path);
  return root === '/' || value === root || value.startsWith(root + '/');
}

export function isManagedProject(path: string, repo: string) {
  return !!repo && resolve(path) === managedRepoPath(repo);
}
