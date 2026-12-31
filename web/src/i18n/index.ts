import { createContext, useContext } from 'react';
import { de } from './de';
import { en, type MessageKey } from './en';

export type { MessageKey };
export type Lang = 'de' | 'en';
export const LANGS: readonly Lang[] = ['de', 'en'];

const dictionaries: Record<Lang, Record<MessageKey, string>> = { de, en };
const STORAGE_KEY = 'shelfmate.lang';

/** Looks up a message and fills `{name}` placeholders. */
export function translate(lang: Lang, key: MessageKey, params?: Record<string, string | number>): string {
  const text = dictionaries[lang][key];
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) => String(params[name] ?? placeholder));
}

/** The first of the user's languages that we have, else English. */
export function detectLang(languages: readonly string[]): Lang {
  for (const tag of languages) {
    const lang = LANGS.find((l) => l === tag.slice(0, 2).toLowerCase());
    if (lang) return lang;
  }
  return 'en';
}

/** The language chosen earlier, or the browser's. */
export function loadLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    const lang = LANGS.find((l) => l === saved);
    if (lang) return lang;
  } catch {
    // localStorage can be blocked
  }
  return detectLang(typeof navigator === 'undefined' ? [] : navigator.languages);
}

export function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // then the choice lasts until the app is closed
  }
}

export interface I18n {
  lang: Lang;
  /** Switches the language and remembers it. */
  setLang: (lang: Lang) => void;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
  /** `count.items` and 3 give "3 items". */
  count: (key: 'count.items' | 'count.boxes' | 'count.photos' | 'count.changes', count: number) => string;
  /** A date with its time, in the chosen language. */
  dateTime: (date: Date) => string;
}

export const I18nContext = createContext<I18n | null>(null);

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n outside I18nProvider');
  return value;
}
