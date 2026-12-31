import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './ErrorBoundary';
import { I18nProvider } from './i18n/I18nProvider';
import { initInstallPrompt } from './platform/install';
import { ensurePersistentStorage } from './platform/persist';
import { trackVisibleHeight } from './platform/viewport';
import { db, openAtStart } from './storage';
import { sync } from './sync';
import './styles.css';

initInstallPrompt();
trackVisibleHeight();
openAtStart(db);
sync.start();
void ensurePersistentStorage(db).catch(() => undefined);

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ErrorBoundary>
        <I18nProvider>
          <App />
        </I18nProvider>
      </ErrorBoundary>
    </StrictMode>,
  );
}
