import { Component, type ReactNode } from 'react';
import { loadLang, translate } from './i18n';

/** Shows a message instead of a blank page. Outside I18nProvider, so it also covers that. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="empty">
        <p role="alert">{translate(loadLang(), 'app.error')}</p>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          {translate(loadLang(), 'app.reload')}
        </button>
      </main>
    );
  }
}
