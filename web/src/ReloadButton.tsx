import { useState } from 'react';
import { loadLang, translate } from './i18n';
import { reloadNewest } from './platform/update';
import { router } from './router';

/** Reloads a page that has a problem, into a fixed version if there is one. Works outside I18nProvider. */
export function ReloadButton() {
  const [busy, setBusy] = useState(false);
  const reload = () => {
    setBusy(true);
    void reloadNewest();
  };
  return (
    // Asks first when there is unsaved input.
    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => router.leave(reload)}>
      {translate(loadLang(), busy ? 'app.loading' : 'app.reload')}
    </button>
  );
}
