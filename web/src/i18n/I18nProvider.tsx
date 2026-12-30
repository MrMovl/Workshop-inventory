import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { type I18n, I18nContext, loadLang, saveLang, translate } from './index';

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState(loadLang);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const value = useMemo<I18n>(
    () => ({
      lang,
      setLang: (next) => {
        saveLang(next);
        setLang(next);
      },
      t: (key, params) => translate(lang, key, params),
      count: (key, count) => translate(lang, `${key}.${count === 1 ? 'one' : 'other'}`, { count }),
      dateTime: (date) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(date),
    }),
    [lang],
  );
  return <I18nContext value={value}>{children}</I18nContext>;
}
