import { useState } from 'react';
import { useI18n } from '../i18n';
import { ReloadButton } from '../ReloadButton';
import { Link, paths } from '../router';
import { sync, type SyncProblem, type SyncStatus, useSyncStatus } from '../sync';
import { ConfirmDialog } from '../ui/Dialog';
import { ErrorText } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { showToast } from '../ui/toast';
import { useAction } from '../ui/useAction';
import { CodeDialog } from './CodeDialog';
import { hasEnded, isSetUp, stateKey } from './syncText';

/** More problems than anyone goes through at once. */
const MAX_PROBLEMS = 20;

/** Automatic backup in the settings. */
export function SyncSection() {
  const { t } = useI18n();
  const status = useSyncStatus();
  const isOn = isSetUp(status);
  if (isOn === undefined) return null;
  return (
    <section className="card">
      <h2>{t('sync.title')}</h2>
      {isOn ? (
        <SetUp status={status} />
      ) : (
        <>
          <p>{t('sync.what')}</p>
          <p>{t('sync.needsCode')}</p>
          <Link to={paths.connect} className="btn btn-primary">
            {t('sync.setUp')}
          </Link>
        </>
      )}
    </section>
  );
}

function SetUp({ status }: { status: SyncStatus }) {
  const { t, count, dateTime } = useI18n();
  const { state, pending, lastSuccessAt, problems } = status;
  const { busy, error, run } = useAction();
  const [code, setCode] = useState<string | null>(null);
  const [isLeaving, setIsLeaving] = useState(false);
  const ended = hasEnded(state);

  const saveNow = () =>
    run(async () => {
      await sync.syncNow();
      const now = sync.getStatus();
      if (now.state === 'upToDate') showToast(t(stateKey(now)));
    });
  const showCode = () => run(async () => setCode(await sync.getCode()));
  const disconnect = () =>
    run(async () => {
      const isTold = await sync.disconnect();
      showToast(t(isTold ? 'sync.disconnected' : 'sync.disconnectedHere'));
      return 'left';
    });

  return (
    <>
      <div className="dialog-text">
        <p role="status">
          <strong>{t(stateKey(status))}</strong>
        </p>
        {pending > 0 && <p>{t('sync.pending', { changes: count('count.changes', pending) })}</p>}
        <p className="hint">{lastSuccessAt === null ? t('sync.never') : t('sync.last', { date: dateTime(new Date(lastSuccessAt)) })}</p>
      </div>
      {problems.length > 0 && <Problems problems={problems} />}
      <ErrorText>{!isLeaving && error && t(error)}</ErrorText>
      <div className="stack">
        {ended ? (
          <Link to={paths.connect} className="btn btn-primary">
            {t('sync.connectAgain')}
          </Link>
        ) : state === 'outdated' ? (
          <ReloadButton />
        ) : (
          <button type="button" className="btn btn-primary" disabled={busy || state === 'sending'} onClick={() => void saveNow()}>
            {t(busy && !isLeaving ? 'sync.nowBusy' : 'sync.now')}
          </button>
        )}
        {state !== 'disconnected' && (
          <button type="button" className="btn" disabled={busy} onClick={() => void showCode()}>
            {t('sync.showCode')}
          </button>
        )}
        <button type="button" className="btn btn-quiet btn-delete" disabled={busy} onClick={() => setIsLeaving(true)}>
          {t('sync.disconnect')}
        </button>
      </div>
      {code && <CodeDialog code={code} onClose={() => setCode(null)} />}
      {isLeaving && (
        <ConfirmDialog
          title={t('sync.disconnectTitle')}
          confirm={t('sync.disconnect')}
          busy={busy}
          error={error && t(error)}
          onConfirm={() => void disconnect()}
          onCancel={() => setIsLeaving(false)}
        >
          <p>{t('sync.disconnectText')}</p>
          {pending > 0 && <p>{t('sync.pending', { changes: count('count.changes', pending) })}</p>}
        </ConfirmDialog>
      )}
    </>
  );
}

function Problems({ problems }: { problems: readonly SyncProblem[] }) {
  const { t } = useI18n();
  return (
    <div>
      <h3 className="section-title">{t('sync.problems')}</h3>
      <ul className="list">
        {problems.slice(0, MAX_PROBLEMS).map((problem) => (
          <li key={problem.uid}>
            <ProblemRow problem={problem} />
          </li>
        ))}
      </ul>
      {problems.length > MAX_PROBLEMS && <p className="hint">{t('sync.moreProblems', { count: problems.length - MAX_PROBLEMS })}</p>}
    </div>
  );
}

function ProblemRow({ problem: { kind, id, name, reason } }: { problem: SyncProblem }) {
  const { t } = useI18n();
  const text = (
    <span className="row-text">
      <span className="row-name">{id === null ? t('sync.problem.deleted') : name}</span>
      <span>{t(`sync.problem.${reason}`)}</span>
    </span>
  );
  // A category has no page of its own.
  if (id === null || kind === 'category') return <div className="row row-still">{text}</div>;
  return (
    <Link to={kind === 'box' ? paths.box(id) : paths.item(id)} className="row">
      {text}
      <Icon name="forward" />
    </Link>
  );
}
