// Drawing and reading QR codes, without BarcodeDetector, which Safari lacks.
import jsQR from 'jsqr';
import { encode } from 'uqr';
import { canvasCodec, fitSize } from './image';

export interface QrImage {
  /** Modules on each side, with the quiet zone of 4 around the code. */
  size: number;
  /** An SVG path of the dark modules, one unit each. */
  path: string;
}

export function drawQr(text: string): QrImage {
  const { data, size } = encode(text, { ecc: 'M', border: 4 });
  let path = '';
  for (const [y, row] of data.entries()) {
    for (let x = 0; x < size; x++) {
      const start = x;
      while (row[x]) x++;
      if (x > start) path += `M${start} ${y}h${x - start}v1H${start}z`;
    }
  }
  return { size, path };
}

/** The text of a QR code in the pixels, or null if there is none. */
export const readQr = ({ data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>): string | null =>
  // Ours are always dark on white. Looking for the opposite too would take twice as long.
  jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data || null;

/** Long side of the pictures looked at: enough for a code that fills a third of it, and quick on an older phone. */
const VIDEO_EDGE = 720;
/** Photos of a screen have patterns that go away at one size or another. */
const PHOTO_EDGES = [1000, 600, 1600];

/** Reads one frame of a running video. The canvas is used again for the next one. */
export function readQrFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): string | null {
  if (!video.videoWidth) return null;
  return readScaled(video, video.videoWidth, video.videoHeight, VIDEO_EDGE, canvas);
}

/** Reads the code in a photo. Throws if the file is no image. */
export async function readQrPhoto(file: Blob): Promise<string | null> {
  const { source, width, height, close } = await canvasCodec().decode(file);
  const canvas = document.createElement('canvas');
  try {
    for (const edge of PHOTO_EDGES) {
      const text = readScaled(source as CanvasImageSource, width, height, edge, canvas);
      if (text) return text;
    }
    return null;
  } finally {
    close?.();
    canvas.width = canvas.height = 0;
  }
}

function readScaled(source: CanvasImageSource, w: number, h: number, edge: number, canvas: HTMLCanvasElement): string | null {
  const { width, height } = fitSize(w, h, edge);
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context || !width) return null;
  context.drawImage(source, 0, 0, width, height);
  return readQr(context.getImageData(0, 0, width, height));
}
