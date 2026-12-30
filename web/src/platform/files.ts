// Saving JSON files. An app installed on the iPhone's home screen has no real download, so the
// share sheet is used there (Files, mail). Elsewhere the file is downloaded, on Android too: Chrome
// refuses to share .json files with NotAllowedError, although canShare says yes.
import { isIos } from './install';

/**
 * How a file was saved.
 * `cancelled`: the user closed the share sheet.
 * `blocked`: the browser refused the share sheet because the tap that asked for it is too long
 * ago (making the file took a while). Keep the blob and offer a button that calls saveJsonFile
 * with `again`: that tap can share at once. If it is refused too, the file is downloaded.
 */
export type SaveResult = 'shared' | 'downloaded' | 'cancelled' | 'blocked';

export async function saveJsonFile(name: string, blob: Blob, again = false): Promise<SaveResult> {
  if (isIos() && typeof navigator.canShare === 'function') {
    const files = [new File([blob], name, { type: 'application/json' })];
    if (navigator.canShare({ files })) {
      try {
        // Only the file: with a title or text, iOS saves an extra text file next to it.
        await navigator.share({ files });
        return 'shared';
      } catch (e) {
        if (isDomError(e, 'AbortError')) return 'cancelled';
        if (isDomError(e, 'NotAllowedError') && !again) return 'blocked';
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
