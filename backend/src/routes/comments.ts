// Ticket comments (JSON text, or multipart with one screenshot from a run) and their image files.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import multipart from '@fastify/multipart';
import { createReadStream, existsSync } from 'node:fs';
import { row, run, parse, transaction } from '../db.ts';
import { comment, publish, update } from '../engine/events.ts';
import { tick } from '../engine/scheduler.ts';
import { bad, body, params } from '../http.ts';
import { attachmentPath, removeScreenshot, storeScreenshot, MAX_BYTES, TYPES, UploadError, type ImageType } from '../services/attachments.ts';
import { captureScreenshot } from '../services/capture.ts';
import { captureGrant, type CaptureGrant } from '../services/capture-grants.ts';

const ticketExists = (id: number) => !!row('SELECT 1 FROM tickets WHERE id=?', id);

/** The run of this grant, if the request targets it and it is still running. */
function activeRun(ticketId: number, grant: CaptureGrant) {
  const record = row('SELECT * FROM runs WHERE id=? AND ticket_id=?', grant.runId, ticketId);
  if (grant.ticketId !== ticketId || !ticketExists(ticketId) || !record) throw new UploadError(404, 'Ticket or run not found');
  if (grant.revoked || record.status !== 'running') throw new UploadError(409, 'The run is no longer active');
  return record;
}

async function readUpload(req: FastifyRequest) {
  const fields = new Map<string, string>();
  let file: { data: Buffer; type: ImageType } | undefined;
  try {
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        if (part.fieldname !== 'screenshot' || file) throw new UploadError(400, 'Send exactly one file in the field "screenshot"');
        if (!Object.hasOwn(TYPES, part.mimetype)) throw new UploadError(415, 'Only image/png and image/jpeg screenshots are supported');
        file = { data: await part.toBuffer(), type: part.mimetype as ImageType };
      } else {
        if (!['body', 'runId'].includes(part.fieldname) || fields.has(part.fieldname) || part.valueTruncated) throw new UploadError(400, 'Unexpected, repeated or too long form field');
        fields.set(part.fieldname, String(part.value));
      }
    }
  } catch (error: any) {
    if (error instanceof UploadError) throw error;
    if (error.code === 'FST_REQ_FILE_TOO_LARGE') throw new UploadError(413, 'The screenshot exceeds 5 MiB');
    if (['FST_FILES_LIMIT', 'FST_FIELDS_LIMIT', 'FST_PARTS_LIMIT'].includes(error.code)) throw new UploadError(400, 'Too many form parts');
    throw new UploadError(400, 'Invalid multipart request');
  }
  const text = fields.get('body')?.trim(), runId = Number(fields.get('runId'));
  if (!text || !Number.isInteger(runId) || !file) throw new UploadError(400, 'body, runId and screenshot are required');
  return { text, runId, file };
}

async function addScreenshot(req: FastifyRequest, reply: FastifyReply) {
  const ticketId = params(req), grant = captureGrant(req.headers.authorization, 'upload');
  if (!grant) return bad(reply, 'A valid capture token is required', 401);
  try {
    activeRun(ticketId, grant);
    const upload = await readUpload(req);
    if (upload.runId !== grant.runId) throw new UploadError(404, 'Ticket or run not found');
    const image = await storeScreenshot(ticketId, grant.runId, upload.file.data, upload.file.type);
    try {
      // The run may have ended or the ticket been deleted while the image was processed.
      const record = activeRun(ticketId, grant);
      const agent = parse<any>(record.snapshot, {}).agent;
      const roleName = row('SELECT name FROM role_catalog WHERE key=?', record.role)?.name || record.role;
      transaction(() => {
        const commentId = comment(ticketId, agent?.name ? `${agent.name} (${roleName})` : `${roleName} agent`, upload.text,
          { agentId: agent?.id ?? null, roleKey: record.role, agentName: agent?.name || '', roleName });
        run('INSERT INTO attachments(ticket_id,comment_id,run_id,name,mime,width,height,size) VALUES (?,?,?,?,?,?,?,?)',
          ticketId, commentId, grant.runId, image.name, image.mime, image.width, image.height, image.size);
      });
    } catch (error) {
      await removeScreenshot({ ...image, ticket_id: ticketId, run_id: grant.runId });
      throw error;
    }
    publish('ticket', { ticketId });
    return reply.code(201).send({ ok: true });
  } catch (error) {
    if (error instanceof UploadError) return bad(reply, error.message, error.status);
    throw error;
  }
}

/** The agent names a page; the image itself only ever comes from the capture helper. */
async function requestScreenshot(req: any, reply: FastifyReply) {
  const ticketId = params(req), grant = captureGrant(req.headers.authorization, 'request');
  if (!grant) return bad(reply, 'A valid capture token is required', 401);
  try {
    activeRun(ticketId, grant);
  } catch (error) {
    if (error instanceof UploadError) return bad(reply, error.message, error.status);
    throw error;
  }
  const { url, body: text, width = 1280, height = 800, fullPage = false } = body(req);
  if (typeof text !== 'string' || !text.trim() || text.length > 16000) return bad(reply, 'A comment of at most 16000 characters is required');
  // file:, data: and friends would turn a screenshot into a way to publish local files.
  if (typeof url !== 'string' || !URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol)) return bad(reply, 'Only http and https URLs can be captured');
  if (![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= 4096)) return bad(reply, 'width and height must be between 1 and 4096');
  const result = await captureScreenshot(ticketId, grant.runId, { url, body: text.trim(), width, height, fullPage: fullPage === true });
  return result.status === 201 ? reply.code(201).send({ ok: true }) : bad(reply, result.error, result.status);
}

function sendImage(thumbnail: boolean) {
  return async (req: any, reply: FastifyReply) => {
    const ticketId = params(req);
    const attachment = ticketExists(ticketId)
      ? row('SELECT * FROM attachments WHERE id=? AND ticket_id=?', Number(req.params.attachmentId), ticketId)
      : undefined;
    const path = attachment && attachmentPath(attachment as any, thumbnail);
    if (!path || !existsSync(path)) return bad(reply, 'Screenshot unavailable', 404);
    return reply.type(attachment!.mime).header('x-content-type-options', 'nosniff').send(createReadStream(path));
  };
}

export async function commentRoutes(app: FastifyInstance) {
  // Only this scope accepts multipart bodies.
  await app.register(multipart, { limits: { fileSize: MAX_BYTES, files: 1, fields: 2, parts: 3, fieldSize: 64 * 1024 } });

  app.post('/api/tickets/:id/comments', async (req: any, reply) => {
    if (req.isMultipart()) return addScreenshot(req, reply);
    const id = params(req), b = body(req);
    if (!ticketExists(id) || !b.body?.trim()) return bad(reply, 'Ticket and comment required');
    run("INSERT INTO comments(ticket_id,author,body,author_kind) VALUES (?,?,?,'human')", id, 'User', b.body.trim());
    publish('ticket', { ticketId: id });
    // A human reply to a specification conflict requeues clarification; the gate stays until a run passes.
    const t = row('SELECT status,flag FROM tickets WHERE id=?', id)!;
    if (t.status === 'ready_check' && t.flag === 'needs_human' && row('SELECT 1 FROM spec_conflicts WHERE ticket_id=?', id)) {
      update(id, 'ready_check');
      void tick();
    }
    return reply.code(201).send({ ok: true });
  });

  app.post('/api/tickets/:id/screenshots', requestScreenshot);
  app.get('/api/tickets/:id/attachments/:attachmentId', sendImage(false));
  app.get('/api/tickets/:id/attachments/:attachmentId/thumbnail', sendImage(true));
}
