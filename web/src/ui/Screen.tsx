import { type ReactNode, useEffect, useRef } from 'react';
import { useI18n } from '../i18n';
import { paths, router, useScrollRestore } from '../router';
import { Icon } from './Icon';

interface ScreenProps {
  /** Shown in the bar. Leave it out when the page has its own h1. */
  title?: string;
  /** Right side of the bar. */
  action?: ReactNode;
  /** Buttons that stay at the bottom edge. */
  bottom?: ReactNode;
  children: ReactNode;
}

/** A page below the home page: bar with a back button, content, and buttons at the bottom. */
export function Screen({ title, action, bottom, children }: ScreenProps) {
  const { t } = useI18n();
  const main = useRef<HTMLElement>(null);
  useScrollRestore(true);
  useEffect(() => {
    // Screen readers go on at the new page. A form focuses its first field instead.
    if (!main.current?.contains(document.activeElement)) main.current?.focus({ preventScroll: true });
  }, []);
  return (
    <main className="screen" ref={main} tabIndex={-1}>
      <header className="bar">
        <button type="button" className="bar-back" onClick={() => router.back()}>
          <Icon name="back" />
          <span className={title ? 'sr-only' : undefined}>{t('common.back')}</span>
        </button>
        {title && <h1 className="bar-title">{title}</h1>}
        <div className="bar-action">{action}</div>
      </header>
      <div className="content">{children}</div>
      {bottom && <div className="bottom">{bottom}</div>}
    </main>
  );
}

export function NotFoundScreen() {
  const { t } = useI18n();
  return (
    <Screen>
      <div className="empty">
        <h1>{t('common.notFound')}</h1>
        <button type="button" className="btn btn-primary" onClick={() => router.replace(paths.home)}>
          {t('common.toHome')}
        </button>
      </div>
    </Screen>
  );
}
