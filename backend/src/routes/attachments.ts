// Images that users embed in ticket descriptions. They live in DATA_DIR/attachments, outside any repository.
import type { FastifyInstance } from 'fastify';
import { createReadStream, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { bad } from '../http.ts';
import { decodes, imageInfo, MAX_IMAGE_BYTES, MAX_IMAGE_SIDE } from '../services/images.ts';

const NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg)$/;
const TOO_LARGE = 'Image is larger than 5 MiB';
const UNSUPPORTED = 'Only PNG and JPEG images are supported';
const INVALID = 'The file is not a valid PNG or JPEG image';

const directory = () => resolve(process.env.DATA_DIR || './data', 'attachments');

export async function attachmentRoutes(app: FastifyInstance) {
  // Parsers and the error handler stay scoped to this plugin.
  app.addContentTypeParser(['image/png', 'image/jpeg'], { parseAs: 'buffer' }, (_req, payload, done) => done(null, payload));
  app.setErrorHandler((error: any, req, reply) => {
    if (error.statusCode === 413) return bad(reply, TOO_LARGE, 413);
    if (error.statusCode === 415) return bad(reply, UNSUPPORTED, 415);
    req.log.error({ err: error }, 'Attachment request failed');
    return bad(reply, 'Could not store the image', error.statusCode || 500);
  });

  app.post('/api/attachments', { bodyLimit: MAX_IMAGE_BYTES }, async (req, reply) => {
    const data = req.body;
    if (!Buffer.isBuffer(data)) return bad(reply, UNSUPPORTED, 415);
    const image = await imageInfo(data);
    if (!image || image.type !== req.headers['content-type']) return bad(reply, INVALID);
    if (image.width > MAX_IMAGE_SIDE || image.height > MAX_IMAGE_SIDE) {
      return bad(reply, `Image dimensions exceed ${MAX_IMAGE_SIDE}x${MAX_IMAGE_SIDE}`);
    }
    if (!await decodes(data)) return bad(reply, INVALID);
    const name = `${randomUUID()}.${image.type === 'image/png' ? 'png' : 'jpg'}`;
    const path = join(directory(), name);
    mkdirSync(directory(), { recursive: true });
    writeFileSync(path + '.tmp', data);
    renameSync(path + '.tmp', path);
    return reply.code(201).send({ url: `/api/attachments/${name}` });
  });

  app.get<{ Params: { name: string } }>('/api/attachments/:name', async (req, reply) => {
    const { name } = req.params;
    const path = join(directory(), name);
    if (!NAME.test(name) || !existsSync(path)) return bad(reply, 'Attachment not found', 404);
    reply.header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'private, max-age=31536000, immutable');
    reply.type(name.endsWith('.png') ? 'image/png' : 'image/jpeg');
    return reply.send(createReadStream(path));
  });
}
