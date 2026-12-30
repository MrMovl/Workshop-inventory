import { useI18n } from './i18n';
import { appVersion } from './platform/version';
import { countItems, db, useLive } from './storage';
import { UpdateBanner } from './UpdateBanner';

/** A shell that proves everything runs. The screens replace the content of <main>. */
export function App() {
  const { t, count } = useI18n();
  const items = useLive(() => countItems(db), []);
  return (
    <>
      <main className="app">
        <h1>ShelfMate</h1>
        <p>{items === undefined ? t('app.loading') : count('count.items', items)}</p>
        <p>{t('settings.version', { version: appVersion() ?? 'dev' })}</p>
      </main>
      <UpdateBanner />
    </>
  );
}
