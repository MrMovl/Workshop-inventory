// Saving JSON files. On phones the share sheet is the natural way to put a file somewhere
// (Files, Drive, mail), and an app installed on the iPhone's home screen has no real download.
// So it is used there when it can share files; elsewhere the file is downloaded.
import { isIos } from './install';

const isAndroid = () => typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

/**
 * How a file was saved.
 * `cancelled`: the user closed the share sheet.
 * `blocked`: the browser refused the share sheet because the tap that asked for it is too long
 * ago (making the file took a while). Keep the blob and offer a button that calls saveJsonFile
 * again: that tap can share at once.
 */
export type SaveResult = 'shared' | 'downloaded' | 'cancelled' | 'blocked';

export async function saveJsonFile(name: string, blob: Blob): Promise<SaveResult> {
  if ((isIos() || isAndroid()) && typeof navigator.canShare === 'function') {
    const files = [new File([blob], name, { type: 'application/json' })];
    if (navigator.canShare({ files })) {
      try {
        // Only the file: with a title or text, iOS saves an extra text file next to it.
        await navigator.share({ files });
        return 'shared';
      } catch (e) {
        if (isDomError(e, 'AbortError')) return 'cancelled';
        if (isDomError(e, 'NotAllowedError')) return 'blocked';
        // Fall through to a download.
      }
    }
  }
  download(blob, name);
  return 'downloaded';
}

function isDomError(e: unknown, name: string): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === name;
}

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
