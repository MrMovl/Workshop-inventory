// Photos: resize to at most 1280 px on the long side and re-encode through a canvas as JPEG
// under 400 KB. Re-encoding drops EXIF (GPS, time, camera) and applies the EXIF orientation,
// since createImageBitmap and <img> honour it by default.

export const MAX_PHOTO_EDGE = 1280;
/** Keeps the database and the backups small. */
export const MAX_PHOTO_BYTES = 400 * 1000;
export const START_QUALITY = 0.8;
const MIN_QUALITY = 0.4;
/** Below this the long edge is not reduced further. */
const MIN_EDGE = 480;

/** The target size for an image of `w` x `h`: the long side at most `max`, never enlarged. */
export function fitSize(w: number, h: number, max = MAX_PHOTO_EDGE): { width: number; height: number } {
  if (!(w > 0 && h > 0)) return { width: 0, height: 0 };
  const s = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** What the encoder needs; the browser version uses a canvas, tests use a fake. */
export interface ImageCodec {
  /** Decodes a file into something drawable, with its size (after EXIF orientation). */
  decode(file: Blob): Promise<{ source: unknown; width: number; height: number; close?: () => void }>;
  /** Draws the source scaled to width x height and encodes it as JPEG. */
  encode(source: unknown, width: number, height: number, quality: number): Promise<Blob>;
}

export class PhotoError extends Error {
  constructor(readonly reason: 'decode' | 'encode' | 'tooLarge') {
    super(reason);
    this.name = 'PhotoError';
  }
}

/**
 * Resizes and re-encodes a photo. Lowers the quality in steps until it fits, then the size.
 * Throws PhotoError when the file is no image or can't be made small enough.
 */
export async function preparePhoto(file: Blob, codec: ImageCodec = canvasCodec()): Promise<Blob> {
  let decoded: Awaited<ReturnType<ImageCodec['decode']>>;
  try {
    decoded = await codec.decode(file);
  } catch {
    throw new PhotoError('decode');
  }
  try {
    if (!(decoded.width > 0 && decoded.height > 0)) throw new PhotoError('decode');
    let edge = MAX_PHOTO_EDGE;
    for (;;) {
      const { width, height } = fitSize(decoded.width, decoded.height, edge);
      for (let q = START_QUALITY; q >= MIN_QUALITY - 1e-9; q -= 0.1) {
        let blob: Blob;
        try {
          blob = await codec.encode(decoded.source, width, height, Math.round(q * 100) / 100);
        } catch {
          throw new PhotoError('encode');
        }
        if (blob.type !== 'image/jpeg') throw new PhotoError('encode');
        if (blob.size <= MAX_PHOTO_BYTES) return blob;
      }
      if (edge <= MIN_EDGE) throw new PhotoError('tooLarge');
      edge = Math.max(MIN_EDGE, Math.round(edge * 0.75));
    }
  } finally {
    decoded.close?.();
  }
}

/** The browser codec: createImageBitmap (or an <img>) and a canvas. */
export function canvasCodec(): ImageCodec {
  return {
    async decode(file) {
      if (typeof createImageBitmap === 'function') {
        try {
          const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
          return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
        } catch {
          // Some browsers read a format only as <img>, or run out of memory here.
        }
      }
      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        return { source: img, width: img.naturalWidth, height: img.naturalHeight };
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    async encode(source, width, height, quality) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      // JPEG has no transparency; without this it turns black.
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source as CanvasImageSource, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      canvas.width = canvas.height = 0;
      if (!blob) throw new Error('toBlob failed');
      return blob;
    },
  };
}
