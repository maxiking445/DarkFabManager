// Validation of uploaded images. Every pixel is decoded, so a stored image is one that can be rendered.
import sharp from 'sharp';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 4096;

export type ImageInfo = { type: 'image/png' | 'image/jpeg'; width: number; height: number };

/** Format and dimensions from the header. Undefined when the data is not a PNG or JPEG. */
export async function imageInfo(data: Buffer): Promise<ImageInfo | undefined> {
  try {
    const { format, width, height } = await sharp(data, { limitInputPixels: false }).metadata();
    if ((format === 'png' || format === 'jpeg') && width && height) return { type: `image/${format}`, width, height };
  } catch { /* not an image */ }
}

/** False for damaged or truncated pixel data. Call only after checking the dimensions. */
export async function decodes(data: Buffer) {
  try {
    await sharp(data, { failOn: 'warning', limitInputPixels: MAX_IMAGE_SIDE * MAX_IMAGE_SIDE }).stats();
    return true;
  } catch {
    return false;
  }
}
