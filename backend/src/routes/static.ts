import type { FastifyInstance } from 'fastify';
import { existsSync, readFileSync, createReadStream } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bad } from '../http.ts';

const MIME_TYPES: Record<string, string> = { js: 'application/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png' };

/** Serves the built frontend (frontend/dist, or FRONTEND_DIST). Must be registered last. */
export async function staticRoutes(app: FastifyInstance) {
  const dist = resolve(process.env.FRONTEND_DIST || fileURLToPath(new URL('../../../frontend/dist', import.meta.url)));

  app.get('/', async (_req, reply) => reply.type('text/html').send(readFileSync(join(dist, 'index.html'))));

  app.get('/*', async (req: any, reply) => {
    const path = resolve(dist, '.' + req.url);
    if (!path.startsWith(dist + '/') || !existsSync(path)) return bad(reply, 'Not found', 404);
    const ext = path.split('.').at(-1);
    reply.type(MIME_TYPES[ext || ''] || 'application/octet-stream');
    return reply.send(createReadStream(path));
  });
}
