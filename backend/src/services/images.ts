// Structural validation of uploaded images. It checks containers and dimensions, it does not decode pixels.
import { crc32 } from 'node:zlib';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 4096;

export type ImageInfo = { type: 'image/png' | 'image/jpeg'; width: number; height: number };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Walks all chunks, so truncated or damaged files are rejected. */
function png(data: Buffer): ImageInfo | undefined {
  let offset = 8, width = 0, height = 0, pixels = false;
  while (offset + 12 <= data.length) {
    const length = data.readUInt32BE(offset), end = offset + 12 + length;
    if (end > data.length || crc32(data.subarray(offset + 4, end - 4)) !== data.readUInt32BE(end - 4)) return;
    const type = data.toString('latin1', offset + 4, offset + 8);
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13) return;
      width = data.readUInt32BE(offset + 8);
      height = data.readUInt32BE(offset + 12);
    }
    if (type === 'IDAT') pixels = true;
    if (type === 'IEND') return pixels && width && height ? { type: 'image/png', width, height } : undefined;
    offset = end;
  }
}

/** Follows the marker segments up to the scan data and requires the end marker. */
function jpeg(data: Buffer): ImageInfo | undefined {
  let offset = 2, width = 0, height = 0;
  while (offset + 4 <= data.length && data[offset] === 0xff) {
    const marker = data[offset + 1];
    if (marker === 0xff) { offset++; continue; }
    const length = data.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > data.length) return;
    // Start-of-frame markers, excluding DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 7) return;
      height = data.readUInt16BE(offset + 5);
      width = data.readUInt16BE(offset + 7);
    }
    if (marker === 0xda) {
      const complete = data.lastIndexOf(Buffer.from([0xff, 0xd9])) > offset;
      return complete && width && height ? { type: 'image/jpeg', width, height } : undefined;
    }
    offset += 2 + length;
  }
}

export function imageInfo(data: Buffer): ImageInfo | undefined {
  if (data.subarray(0, 8).equals(PNG_SIGNATURE)) return png(data);
  if (data[0] === 0xff && data[1] === 0xd8) return jpeg(data);
}
