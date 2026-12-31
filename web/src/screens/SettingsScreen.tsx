import { IMPRESSUM_URL } from '../config';
import { type Lang, LANGS, useI18n } from '../i18n';
import { appVersion } from '../platform/version';
import { countBoxes, db, useLive } from '../storage';
import { useSyncStatus } from '../sync';
import { Screen } from '../ui/Screen';
import { BackupSection } from './BackupSection';
import { InstallSection } from './InstallHelp';
import { SyncSection } from './SyncSection';
import { isSetUp } from './syncText';

const LANG_NAMES: Record<Lang, string> = { de: 'Deutsch', en: 'English' };

export function SettingsScreen() {
  const { t, lang, setLang } = useI18n();
  const boxes = useLive(() => countBoxes(db), []);
  const isSync = isSetUp(useSyncStatus());
  return (
    <Screen title={t('nav.settings')}>
      {isSync && <SyncSection />}
      <BackupSection />
      {!isSync && <SyncSection />}
      {boxes !== undefined && <InstallSection hasData={boxes > 0} />}
      <section className="card">
        <fieldset className="field">
          <legend>
            <h2>{t('settings.language')}</h2>
          </legend>
          <div className="chips">
            {LANGS.map((option) => (
              <label key={option} className="chip" lang={option}>
                <input type="radio" name="lang" checked={lang === option} onChange={() => setLang(option)} />
                {LANG_NAMES[option]}
              </label>
            ))}
          </div>
        </fieldset>
      </section>
      <section className="card">
        <h2>{t('settings.about')}</h2>
        {isSync !== undefined && <p>{t(isSync ? 'settings.privacyWithSync' : 'settings.privacy')}</p>}
        {IMPRESSUM_URL && (
          <p>
            <a className="btn" href={IMPRESSUM_URL} target="_blank" rel="noreferrer">
              {t('settings.impressum')}
            </a>
          </p>
        )}
        <p className="hint">{t('settings.version', { version: appVersion() ?? 'dev' })}</p>
        <a className="btn btn-quiet" href="/licenses.txt" target="_blank" rel="noreferrer">
          {t('settings.licenses')}
        </a>
      </section>
    </Screen>
  );
}
