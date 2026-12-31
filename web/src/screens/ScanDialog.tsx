import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import type { MessageKey } from '../i18n';
import { useI18n } from '../i18n';
import { type CameraProblem, cameraProblem, openCamera, stopCamera } from '../platform/camera';
import { readQrFrame, readQrPhoto } from '../platform/qr';
import { readScanned } from '../sync';
import { Dialog } from '../ui/Dialog';
import { ErrorText } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { ACCEPT_PHOTO } from '../ui/PhotoField';

/** Between two looks at the picture. */
const PAUSE = 150;

type Camera = 'starting' | 'running' | 'paused' | CameraProblem;

const CAMERA_TEXT: Record<Camera, MessageKey> = {
  starting: 'scan.starting',
  running: 'scan.aim',
  paused: 'scan.paused',
  denied: 'scan.denied',
  missing: 'scan.missing',
  failed: 'scan.failed',
};

interface Props {
  /** A valid code was read. */
  onCode: (code: string) => void;
  onClose: () => void;
}

/** Reads the QR code of another device with the camera or from a photo. What it reads is never opened. */
export function ScanDialog({ onCode, onClose }: Props) {
  const { t } = useI18n();
  const video = useRef<HTMLVideoElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const isOpen = useRef(true);
  const [camera, setCamera] = useState<Camera>('starting');
  const [error, setError] = useState<MessageKey | null>(null);
  const [isReading, setIsReading] = useState(false);
  /** Counts the starts of the camera. */
  const [start, setStart] = useState(0);
  const found = useRef(onCode);
  found.current = onCode;

  useEffect(() => {
    isOpen.current = true;
    return () => void (isOpen.current = false);
  }, []);

  useEffect(() => {
    const screen = video.current;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const canvas = document.createElement('canvas');

    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      stopCamera(stream);
      stream = null;
      if (screen) screen.srcObject = null;
    };
    const pause = () => {
      if (stopped) return;
      stop();
      setCamera('paused');
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') pause();
    };
    const look = () => {
      if (stopped || !screen) return;
      const text = readQrFrame(screen, canvas);
      const code = text === null ? null : readScanned(text);
      if (code) {
        stop();
        return found.current(code);
      }
      if (text !== null) setError('scan.notOurs');
      timer = setTimeout(look, PAUSE);
    };

    setCamera('starting');
    openCamera().then(
      async (opened) => {
        // Closed or hidden while the browser was asking.
        if (stopped || !screen) return stopCamera(opened);
        stream = opened;
        // The phone can take the camera away, for example for a call.
        for (const track of opened.getVideoTracks()) track.addEventListener('ended', pause);
        screen.srcObject = opened;
        await screen.play().catch(() => undefined);
        if (stopped) return;
        setCamera('running');
        look();
      },
      (reason: unknown) => {
        if (!stopped) setCamera(cameraProblem(reason));
      },
    );
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', pause);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', pause);
      stop();
    };
  }, [start]);

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setError(null);
    setIsReading(true);
    let problem: MessageKey = 'scan.nothing';
    try {
      const text = await readQrPhoto(file);
      const code = text === null ? null : readScanned(text);
      if (!isOpen.current) return;
      if (code) return onCode(code);
      if (text !== null) problem = 'scan.notOurs';
    } catch {
      problem = 'photo.failed';
    }
    if (!isOpen.current) return;
    setIsReading(false);
    setError(problem);
  };

  const hasPicture = camera === 'starting' || camera === 'running';
  return (
    <Dialog title={t('scan.title')} onClose={onClose}>
      {/* iOS shows a video inside the page only with these attributes. */}
      <video ref={video} className="scan-video" hidden={!hasPicture} muted playsInline aria-hidden="true" />
      <p role="status">{t(isReading ? 'scan.reading' : CAMERA_TEXT[camera])}</p>
      <ErrorText>{error && t(error)}</ErrorText>
      <div className="stack">
        {(camera === 'paused' || camera === 'failed') && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setError(null);
              setStart(start + 1);
            }}
          >
            {t('scan.again')}
          </button>
        )}
        <button type="button" className="btn" disabled={isReading} onClick={() => input.current?.click()}>
          <Icon name="camera" />
          {t('scan.photo')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('scan.type')}
        </button>
      </div>
      <input ref={input} type="file" accept={ACCEPT_PHOTO} hidden onChange={(event) => void pick(event)} />
    </Dialog>
  );
}
