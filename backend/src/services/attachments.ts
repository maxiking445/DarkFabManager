// Screenshot files of ticket comments, stored under DATA_DIR/attachments/<ticket>/<run>/ with generated names.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

export const MAX_BYTES = 5 * 1024 * 1024;
const MAX_SIDE = 4096;
const MAX_PIXELS = 16_777_216;
const THUMBNAIL = { width: 320, height: 180 };
export const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg' } as const;
export type ImageType = keyof typeof TYPES;

export class UploadError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export type StoredImage = { name: string; mime: ImageType; width: number; height: number; size: number };

const root = () => resolve(process.env.DATA_DIR || './data', 'attachments');
const directory = (ticketId: number, runId: number) => join(root(), String(ticketId), String(runId));

export function attachmentPath(a: { ticket_id: number; run_id: number; name: string; mime: string }, thumbnail = false) {
  return join(directory(a.ticket_id, a.run_id), `${a.name}${thumbnail ? '.thumb' : ''}.${TYPES[a.mime as ImageType]}`);
}

/** Type by content, not by what the client claims. */
function sniff(data: Buffer): ImageType | undefined {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
}

/** libvips reads only the first frame of an animated PNG, so look for its animation chunk. */
function animatedPng(data: Buffer) {
  for (let offset = 8; offset + 8 <= data.length; offset += 12 + data.readUInt32BE(offset)) {
    if (data.toString('latin1', offset + 4, offset + 8) === 'acTL') return true;
  }
  return false;
}

/** Validates the upload and re-encodes it without metadata, together with its thumbnail. */
async function encode(data: Buffer, declared: ImageType) {
  const mime = sniff(data);
  if (!mime) throw new UploadError(422, 'The screenshot is not a valid PNG or JPEG image');
  if (mime !== declared) throw new UploadError(422, `The screenshot content does not match its type ${declared}`);
  if (mime === 'image/png' && animatedPng(data)) throw new UploadError(415, 'Animated images are not supported');
  const tooLarge = () => new UploadError(413, `The screenshot exceeds ${MAX_SIDE} pixels per side or ${MAX_PIXELS} pixels`);
  const open = () => sharp(data, { failOn: 'warning', limitInputPixels: MAX_PIXELS });
  try {
    // Reads the header only, so oversized images are refused before they are decoded.
    const header = await sharp(data, { limitInputPixels: false }).metadata();
    if (!header.width || !header.height) throw new UploadError(422, 'The screenshot could not be decoded');
    if (header.width > MAX_SIDE || header.height > MAX_SIDE || header.width * header.height > MAX_PIXELS) throw tooLarge();
    if ((header.pages || 1) > 1) throw new UploadError(415, 'Animated images are not supported');
    const output = (image: sharp.Sharp) => mime === 'image/png' ? image.png() : image.jpeg({ quality: 90 });
    // rotate() applies the EXIF orientation before the metadata is dropped.
    const full = await output(open().rotate()).toBuffer({ resolveWithObject: true });
    const thumbnail = await output(open().rotate().resize({ ...THUMBNAIL, fit: 'inside', withoutEnlargement: true })).toBuffer();
    // Re-encoding can grow a file; the limit also holds for what is stored.
    if (full.data.length > MAX_BYTES) throw new UploadError(413, 'The screenshot exceeds 5 MiB after re-encoding');
    return { mime, full: full.data, thumbnail, width: full.info.width, height: full.info.height };
  } catch (error) {
    if (error instanceof UploadError) throw error;
    throw new UploadError(422, 'The screenshot is malformed and could not be decoded');
  }
}

export async function storeScreenshot(ticketId: number, runId: number, data: Buffer, declared: ImageType): Promise<StoredImage> {
  const { mime, full, thumbnail, width, height } = await encode(data, declared);
  const image = { name: randomUUID(), mime, width, height, size: full.length };
  const file = { ...image, ticket_id: ticketId, run_id: runId };
  try {
    await mkdir(directory(ticketId, runId), { recursive: true });
    await writeFile(attachmentPath(file), full, { flag: 'wx' });
    await writeFile(attachmentPath(file, true), thumbnail, { flag: 'wx' });
  } catch (error) {
    await removeScreenshot(file);
    throw error;
  }
  return image;
}

export async function removeScreenshot(file: Parameters<typeof attachmentPath>[0]) {
  await Promise.all([false, true].map(thumbnail => rm(attachmentPath(file, thumbnail), { force: true }).catch(() => {})));
}

export async function removeTicketAttachments(ticketId: number) {
  await rm(join(root(), String(ticketId)), { recursive: true, force: true });
}

/** What the API tells about an attachment: never a filesystem path. */
export function attachmentView(a: Record<string, any>) {
  const url = `/api/tickets/${a.ticket_id}/attachments/${a.id}`;
  const file = a as Parameters<typeof attachmentPath>[0];
  return {
    id: a.id as number, run_id: a.run_id as number, width: a.width as number, height: a.height as number,
    url, thumbnail_url: `${url}/thumbnail`,
    available: existsSync(attachmentPath(file)) && existsSync(attachmentPath(file, true))
  };
}
