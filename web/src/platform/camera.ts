/** denied: by the user or the settings. missing: no camera, or the browser offers none. failed: in use elsewhere, or anything else. */
export type CameraProblem = 'denied' | 'missing' | 'failed';

/** Opens the rear camera. The caller has to stop the stream with stopCamera. */
export async function openCamera(): Promise<MediaStream> {
  // Undefined in old browsers and without https.
  const devices = navigator.mediaDevices as MediaDevices | undefined;
  if (!devices?.getUserMedia) throw new DOMException('', 'NotFoundError');
  return devices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } } });
}

export function stopCamera(stream: MediaStream | null | undefined): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

export function cameraProblem(error: unknown): CameraProblem {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  return name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : 'failed';
}
