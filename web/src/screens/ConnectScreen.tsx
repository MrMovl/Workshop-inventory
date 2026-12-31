import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isQuotaError } from '../forms';
import { type MessageKey, useI18n } from '../i18n';
import { isIosBrowser } from '../platform/install';
import { paths, router } from '../router';
import { countBoxes, db, reconnect, useLive } from '../storage';
import { type CodeInput, type ConnectResult, type ConnectSession, countCodeChars, formatCode, formatCodeInput, isSyncError, parseCode, type PullProgress, sync, useSyncStatus } from '../sync';
import { CopyButton } from '../ui/CopyButton';
import { ErrorText, TextField } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { Screen } from '../ui/Screen';
import { showToast } from '../ui/toast';
import { BackupMessage } from './BackupMessage';
import { InstallSection } from './InstallHelp';
import { ScanDialog } from './ScanDialog';
import { codeProblem, connectError, hasEnded, isSetUp, type Message } from './syncText';
import { useBackupExport } from './useBackupExport';

type Phase =
  | { name: 'input'; error?: Message }
  /** Asking the server for access. */
  | { name: 'opening' }
  /** `changed`: what was shown before is no longer true. */
  | { name: 'ask'; session: ConnectSession; changed?: MessageKey }
  | { name: 'working'; session: ConnectSession; progress: PullProgress | null }
  /** Can be tried again with the same answer. */
  | { name: 'failed'; session: ConnectSession; error: Message }
  /** `isNew`: neither side had boxes or items. */
  | { name: 'done'; result: ConnectResult; isNew: boolean };

const START: Phase = { name: 'input' };

/** Sets up automatic backup with a code. Leaving the page stops it, as long as nothing has changed here. */
export function ConnectScreen() {
  const { t } = useI18n();
  const status = useSyncStatus();
  const linkCode = useSyncExternalStore(router.subscribe, () => router.linkCode);
  const [input, setInput] = useState<CodeInput>({ text: '', caret: 0 });
  const [phase, setPhase] = useState<Phase>(START);
  const [inBrowser, setInBrowser] = useState(false);
  /** Not finished: to be cancelled when the page is left. */
  const open = useRef<ConnectSession | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    if (linkCode === null) return;
    router.linkCode = null;
    setInput(formatCodeInput(linkCode));
  }, [linkCode]);

  // Taken over: this device can come back with the code it has.
  useEffect(() => {
    if (status.state !== 'takenOver') return;
    sync.getCode().then(
      (code) => mounted.current && code && setInput((now) => (now.text ? now : formatCodeInput(code))),
      () => undefined,
    );
  }, [status.state]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const session = open.current;
      open.current = null;
      // Too late means that the device is connected by now.
      void session?.cancel().then((stopped) => showToast(t(stopped ? 'connect.stopped' : 'connect.doneTitle')));
    };
  }, []);

  const connect = async () => {
    const error = codeProblem(input.text);
    if (error) return setPhase({ name: 'input', error });
    setPhase({ name: 'opening' });
    try {
      const session = await sync.connect(input.text);
      if (!mounted.current) return void session.cancel();
      open.current = session;
      await go(session);
    } catch (e) {
      if (mounted.current) setPhase({ name: 'input', error: connectError(e, isQuotaError) });
    }
  };

  /** Goes on with the session. Asks first if data here would be replaced. */
  const go = async (session: ConnectSession) => {
    if (session.situation === 'bothHaveData') setPhase({ name: 'ask', session });
    else await finish(session);
  };

  const finish = async (session: ConnectSession): Promise<void> => {
    setPhase({ name: 'working', session, progress: null });
    const { boxes, items } = session.device;
    const isNew = session.situation === 'spaceEmpty' && boxes + items === 0;
    try {
      const onProgress = (progress: PullProgress) => mounted.current && open.current === session && setPhase({ name: 'working', session, progress });
      const result = await session.finish({ replaceDevice: session.situation === 'bothHaveData', onProgress });
      if (!mounted.current) return;
      open.current = null;
      setPhase({ name: 'done', result, isNew });
    } catch (e) {
      if (!mounted.current) return;
      if (isSyncError(e, 'cancelled')) return setPhase(START);
      if (isSyncError(e, 'deviceChanged', 'spaceChanged')) {
        // The summaries are new. Without a question it can go on at once, but not in circles.
        const changed = e.reason === 'deviceChanged' ? 'connect.deviceChanged' : session.space.unusable ? 'connect.spacePartly' : 'connect.spaceChanged';
        return setPhase(session.situation === 'bothHaveData' ? { name: 'ask', session, changed } : { name: 'failed', session, error: { key: changed } });
      }
      if (isSyncError(e, 'unauthorized', 'inactive', 'connected')) {
        stop(session);
        return setPhase({ name: 'input', error: connectError(e, isQuotaError) });
      }
      if (!isSyncError(e)) void reconnect(db);
      setPhase({ name: 'failed', session, error: connectError(e, isQuotaError) });
    }
  };

  const stop = (session: ConnectSession) => {
    open.current = null;
    void session.cancel();
  };

  const cancel = (session: ConnectSession) => {
    // While it works, `finish` tells how it ended: it can be too late to stop.
    if (phase.name === 'working') return void session.cancel();
    stop(session);
    setPhase(START);
    showToast(t('connect.stopped'));
  };

  return <Screen title={t('connect.title')}>{content()}</Screen>;

  function content(): ReactNode {
    switch (phase.name) {
      case 'input':
      case 'opening': {
        const isOn = isSetUp(status);
        if (isOn === undefined) return null;
        if (isOn && !hasEnded(status.state)) return <AlreadyOn />;
        if (isIosBrowser() && !inBrowser) return <OpenInApp code={parseCode(input.text)} onContinue={() => setInBrowser(true)} />;
        return (
          <CodeForm
            input={input}
            onInput={(next) => {
              setInput(next);
              if (phase.name === 'input' && phase.error) setPhase(START);
            }}
            busy={phase.name === 'opening'}
            error={phase.name === 'input' ? phase.error : undefined}
            onConnect={() => void connect()}
          />
        );
      }
      case 'ask':
        return <Question session={phase.session} changed={phase.changed} onReplace={() => void finish(phase.session)} onCancel={() => cancel(phase.session)} />;
      case 'working':
        return <Working progress={phase.progress} onCancel={() => cancel(phase.session)} />;
      case 'failed':
        return (
          <Step title={t('connect.failedTitle')}>
            <ErrorText>{t(phase.error.key, phase.error.params)}</ErrorText>
            <Unusable session={phase.session} />
            <p>{t('connect.unchanged')}</p>
            <div className="stack">
              {phase.error.key !== 'connect.error.unreadable' && (
                <button type="button" className="btn btn-primary" onClick={() => void finish(phase.session)}>
                  {t('connect.retry')}
                </button>
              )}
              <button type="button" className="btn" onClick={() => cancel(phase.session)}>
                {t('common.cancel')}
              </button>
            </div>
          </Step>
        );
      case 'done':
        return <Done result={phase.result} isNew={phase.isNew} />;
    }
  }
}

/** One step of connecting. Its heading takes the focus, since the button that led here is gone. */
function Step({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, []);
  return (
    <section className="card">
      <h2 ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </section>
  );
}

interface CodeFormProps {
  input: CodeInput;
  onInput: (input: CodeInput) => void;
  busy: boolean;
  error: Message | undefined;
  onConnect: () => void;
}

function CodeForm({ input, onInput, busy, error, onConnect }: CodeFormProps) {
  const { t } = useI18n();
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [isScanning, setIsScanning] = useState(false);

  // Dashes come and go while typing. The browser would put the cursor at the end.
  useLayoutEffect(() => {
    if (document.activeElement === field.current) field.current?.setSelectionRange(input.caret, input.caret);
  }, [input]);

  return (
    <>
      <section className="card">
        <p>{t('connect.where')}</p>
        <button type="button" className="btn btn-wide" disabled={busy} onClick={() => setIsScanning(true)}>
          <Icon name="scan" />
          {t('connect.scan')}
        </button>
        <TextField
          ref={field}
          label={t('connect.code')}
          placeholder="ABCDE-FGHJK-MNPQR-STVWX"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          readOnly={busy}
          value={input.text}
          onChange={(text) => onInput(formatCodeInput(text, field.current?.selectionStart ?? text.length))}
          error={error ? t(error.key, error.params) : null}
        />
        <button ref={button} type="button" className="btn btn-primary btn-wide" disabled={busy} onClick={onConnect}>
          {t(busy ? 'connect.connecting' : 'connect.connect')}
        </button>
        <span className="sr-only" role="status">
          {busy && t('connect.connecting')}
        </span>
      </section>
      <p className="hint">{t('connect.privacy')}</p>
      {isScanning && (
        <ScanDialog
          onCode={(code) => {
            onInput(formatCodeInput(formatCode(code)));
            setIsScanning(false);
            showToast(t('connect.scanned'));
            // After the dialog has given the focus back.
            setTimeout(() => button.current?.focus());
          }}
          onClose={() => {
            setIsScanning(false);
            if (!countCodeChars(input.text)) setTimeout(() => field.current?.focus());
          }}
        />
      )}
    </>
  );
}

interface QuestionProps {
  session: ConnectSession;
  changed: MessageKey | undefined;
  onReplace: () => void;
  onCancel: () => void;
}

/** Both sides have data: nothing is replaced without this answer. */
function Question({ session, changed, onReplace, onCancel }: QuestionProps) {
  const { t, count, dateTime } = useI18n();
  const { status, isReady, exportNow } = useBackupExport();
  const isBusy = status.busy !== undefined;
  const { device, space } = session;
  const contents = ({ boxes, items, photos }: { boxes: number; items: number; photos: number }) =>
    [count('count.boxes', boxes), count('count.items', items), count('count.photos', photos)].join(', ');
  return (
    <Step title={t('connect.askTitle')}>
      <ErrorText>{changed && t(changed)}</ErrorText>
      <p>{t('connect.askText')}</p>
      <dl className="facts compare">
        <dt>{t('connect.onDevice')}</dt>
        <dd>{contents(device)}</dd>
        <dt>{t('connect.onServer')}</dt>
        <dd>
          {contents(space)}
          {space.lastChangeAt !== null && <span className="hint">{t('connect.lastChange', { date: dateTime(new Date(space.lastChangeAt)) })}</span>}
        </dd>
      </dl>
      <Unusable session={session} />
      <p>{t('connect.askBackup')}</p>
      <BackupMessage status={status} />
      <div className="stack">
        <button type="button" className="btn btn-primary" disabled={isBusy} onClick={() => void exportNow()}>
          {t(isReady ? 'backup.share' : 'backup.export')}
        </button>
        <button type="button" className="btn btn-danger" disabled={isBusy} onClick={onReplace}>
          {t('connect.replace')}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {t('connect.keep')}
        </button>
      </div>
    </Step>
  );
}

/** How much of the space this device can't take over, once that is known. */
function Unusable({ session: { space } }: { session: ConnectSession }) {
  const { t } = useI18n();
  return space.unusable ? <p>{t('connect.unusable', { count: space.unusable })}</p> : null;
}

function Working({ progress, onCancel }: { progress: PullProgress | null; onCancel: () => void }) {
  const { t } = useI18n();
  const [isStopping, setIsStopping] = useState(false);
  const text = t(progress ? `connect.progress.${progress.phase}` : 'connect.connecting');
  return (
    <Step title={t('connect.workingTitle')}>
      <p role="status">{isStopping ? t('connect.stopping') : text}</p>
      <div>
        <progress className="progress" aria-label={text} max={progress?.total || 1} value={progress ? Math.min(progress.done, progress.total) : undefined} />
        {progress !== null && progress.total > 0 && <p className="hint">{t('connect.progress.count', { done: progress.done, total: progress.total })}</p>}
      </div>
      <p>{t('connect.stayOpen')}</p>
      <button
        type="button"
        className="btn"
        disabled={isStopping}
        onClick={() => {
          setIsStopping(true);
          onCancel();
        }}
      >
        {t('common.cancel')}
      </button>
    </Step>
  );
}

function Done({ result: { source, skipped }, isNew }: { result: ConnectResult; isNew: boolean }) {
  const { t } = useI18n();
  return (
    <Step title={t('connect.doneTitle')}>
      <p>{t(isNew ? 'connect.doneNew' : source === 'device' ? 'connect.doneDevice' : 'connect.doneSpace')}</p>
      {skipped.items > 0 && <p>{t('connect.skippedItems', { count: skipped.items })}</p>}
      {skipped.unreadable > 0 && <p>{t('connect.skippedUnreadable', { count: skipped.unreadable })}</p>}
      {skipped.photos > 0 && <p>{t('connect.skippedPhotos', { count: skipped.photos })}</p>}
      <p>{t('code.oneDevice')}</p>
      <button type="button" className="btn btn-primary" onClick={() => router.backPast((path) => path !== paths.home)}>
        {t('common.toHome')}
      </button>
    </Step>
  );
}

function AlreadyOn() {
  const { t } = useI18n();
  return (
    <section className="card">
      <h2>{t('connect.alreadyTitle')}</h2>
      <p>{t('connect.alreadyText')}</p>
      <button type="button" className="btn btn-primary" onClick={() => router.navigate(paths.settings)}>
        {t('connect.toSettings')}
      </button>
    </section>
  );
}

/** In Safari on the iPhone: the app on the home screen would not see what is set up here. */
function OpenInApp({ code, onContinue }: { code: string | null; onContinue: () => void }) {
  const { t } = useI18n();
  const boxes = useLive(() => countBoxes(db), []);
  return (
    <>
      <section className="card">
        <h2>{t('connect.iosTitle')}</h2>
        <p>{t('connect.iosWhy')}</p>
        <ol className="steps">
          <li>{t('connect.iosStep1')}</li>
          <li>{t('connect.iosStep2')}</li>
          <li>{t(code ? 'connect.iosStep3Copied' : 'connect.iosStep3')}</li>
        </ol>
        {code && (
          <>
            <p className="code">{formatCode(code)}</p>
            <CopyButton text={formatCode(code)} label={t('code.copy')} primary />
          </>
        )}
        <button type="button" className="btn btn-quiet" onClick={onContinue}>
          {t('connect.iosContinue')}
        </button>
      </section>
      {boxes !== undefined && <InstallSection hasData={boxes > 0} />}
    </>
  );
}
