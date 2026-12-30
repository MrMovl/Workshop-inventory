import { type ReactNode, useState, useSyncExternalStore } from 'react';
import { useI18n } from '../i18n';
import { canPromptInstall, isIos, isStandalone, promptInstall, subscribeInstall, wasInstalled } from '../platform/install';
import { Icon } from '../ui/Icon';

const DISMISSED = 'shelfmate.installDismissed';

function wasDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISSED) !== null;
  } catch {
    return false;
  }
}

function rememberDismissed(): void {
  try {
    localStorage.setItem(DISMISSED, '1');
  } catch {
    // then it comes back on the next start
  }
}

/** What to do about installing here, or null inside the installed app. */
function useInstallWay(): 'ios' | 'prompt' | 'menu' | null {
  const canPrompt = useSyncExternalStore(subscribeInstall, canPromptInstall);
  const installed = useSyncExternalStore(subscribeInstall, wasInstalled);
  if (isStandalone() || installed) return null;
  if (isIos()) return 'ios';
  return canPrompt ? 'prompt' : 'menu';
}

/** On the home page, where it can be dismissed. */
export function InstallCard({ hasData }: { hasData: boolean }) {
  const { t } = useI18n();
  const way = useInstallWay();
  const [dismissed, setDismissed] = useState(wasDismissed);
  if (dismissed || way === null || way === 'menu') return null;
  return (
    <section className="notice">
      <h2>{t('install.title')}</h2>
      <InstallText way={way} hasData={hasData}>
        <button
          type="button"
          className="btn"
          onClick={() => {
            rememberDismissed();
            setDismissed(true);
          }}
        >
          {t('common.later')}
        </button>
      </InstallText>
    </section>
  );
}

/** In the settings, always there. */
export function InstallSection({ hasData }: { hasData: boolean }) {
  const { t } = useI18n();
  const way = useInstallWay();
  if (way === null) return null;
  return (
    <section className="card">
      <h2>{t('install.title')}</h2>
      <InstallText way={way} hasData={hasData} />
    </section>
  );
}

interface InstallTextProps {
  way: 'ios' | 'prompt' | 'menu';
  hasData: boolean;
  /** Another button. */
  children?: ReactNode;
}

function InstallText({ way, hasData, children }: InstallTextProps) {
  const { t } = useI18n();
  return (
    <>
      <p>{t('install.why')}</p>
      {way === 'ios' && (
        <>
          <p>
            <strong>{t(hasData ? 'install.iosMove' : 'install.iosFirst')}</strong>
          </p>
          <ol className="steps">
            <li>
              {t('install.iosStep1')} <Icon name="share" />
            </li>
            <li>{t('install.iosStep2')}</li>
            <li>{t('install.iosStep3')}</li>
          </ol>
        </>
      )}
      {way === 'menu' && <p>{t('install.menu')}</p>}
      <div className="button-row">
        {way === 'prompt' && (
          <button type="button" className="btn btn-primary" onClick={() => void promptInstall()}>
            {t('install.button')}
          </button>
        )}
        {children}
      </div>
    </>
  );
}
