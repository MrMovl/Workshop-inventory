import { type ReactNode, useEffect, useState } from 'react';
import { isBackupReminderDue } from '../backup';
import { byName } from '../forms';
import { useI18n } from '../i18n';
import { Link, paths, useScrollRestore } from '../router';
import { type Box, db, filterByText, itemCounts, listBoxes, listCategories, recentItems, search as findEntries, useLive } from '../storage';
import { useSyncStatus } from '../sync';
import { closeKeyboardOnEnter } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { BoxRow, ItemWithBoxRow } from '../ui/rows';
import { InstallCard } from './InstallHelp';
import { SyncNotice } from './SyncNotice';
import { isSetUp } from './syncText';

const RECENT = 5;
/** More results than anyone reads; the rest waits behind a button. */
const RESULTS = 50;

/** ms before the backup reminder looks whether automatic backup has done the job. */
const SYNC_HEAD_START = 3000;

export interface Search {
  query: string;
  /** All results instead of the first ones. */
  showAll: boolean;
}

export function HomeScreen({ search, onSearch }: { search: Search; onSearch: (search: Search) => void }) {
  const { t } = useI18n();
  const query = search.query.trim();
  return (
    <main className="screen">
      <header className="home-head">
        <h1>ShelfMate</h1>
        <Link to={paths.settings} className="icon-btn" aria-label={t('nav.settings')}>
          <Icon name="settings" />
        </Link>
      </header>
      <SearchField query={search.query} onQuery={(text) => onSearch({ query: text, showAll: false })} />
      <div className="content">{query ? <Results query={query} showAll={search.showAll} onShowAll={() => onSearch({ ...search, showAll: true })} /> : <Overview />}</div>
      <div className="bottom button-row">
        <Link to={paths.newBox} className="btn">
          <Icon name="plus" />
          {t('nav.newBox')}
        </Link>
        <Link to={paths.newItem()} className="btn btn-primary">
          <Icon name="plus" />
          {t('nav.newItem')}
        </Link>
      </div>
    </main>
  );
}

function SearchField({ query, onQuery }: { query: string; onQuery: (query: string) => void }) {
  const { t } = useI18n();
  return (
    <div className="search" role="search">
      <Icon name="search" />
      <input
        className="input"
        type="search"
        aria-label={t('home.search')}
        placeholder={t('home.searchPlaceholder')}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        value={query}
        onKeyDown={closeKeyboardOnEnter}
        onChange={(event) => {
          onQuery(event.target.value);
          window.scrollTo(0, 0);
        }}
      />
      {query && (
        <button
          type="button"
          className="icon-btn"
          aria-label={t('home.clearSearch')}
          onClick={(event) => {
            onQuery('');
            event.currentTarget.parentElement?.querySelector('input')?.focus();
          }}
        >
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

/** What a box row needs besides the box. */
function useBoxInfo() {
  return useLive(async () => {
    const [counts, categories] = await Promise.all([itemCounts(db), listCategories(db)]);
    return { counts, categories: new Map(categories.map((category) => [category.id, category])) };
  }, []);
}

function BoxRows({ boxes, info }: { boxes: readonly Box[]; info: NonNullable<ReturnType<typeof useBoxInfo>> }) {
  return boxes.map((box) => (
    <BoxRow key={box.id} box={box} items={info.counts.get(box.id) ?? 0} category={info.categories.get(box.categoryId ?? 0)} />
  ));
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="section-title">{title}</h2>
      <ul className="list">{children}</ul>
    </section>
  );
}

function Results({ query, showAll, onShowAll }: { query: string; showAll: boolean; onShowAll: () => void }) {
  const { t, lang, count } = useI18n();
  // The results of the previous text stay until the new ones are there, so the text comes along.
  const found = useLive(async () => {
    const [items, boxes] = await Promise.all([findEntries(db, query, { includeBoxes: false }), listBoxes(db)]);
    return { items: items.filter((result) => result.type === 'item'), boxes, query };
  }, [query]);
  const info = useBoxInfo();
  useScrollRestore(found !== undefined && info !== undefined);
  if (!found || !info) return null;

  const { items } = found;
  // Matches in the name first, each group alphabetical.
  const boxes = filterByText(byName(found.boxes, lang), found.query);
  const isEmpty = items.length + boxes.length === 0;
  const summary = [items.length > 0 && count('count.items', items.length), boxes.length > 0 && count('count.boxes', boxes.length)];
  const shown = showAll ? items : items.slice(0, RESULTS);
  return (
    <>
      <p role="status" className={isEmpty ? 'empty' : 'sr-only'}>
        {isEmpty ? t('home.noResults', { query: found.query }) : summary.filter(Boolean).join(', ')}
      </p>
      {items.length > 0 && (
        <Section title={`${t('home.items')} (${items.length})`}>
          {shown.map((item) => (
            <ItemWithBoxRow key={item.id} item={item} />
          ))}
        </Section>
      )}
      {shown.length < items.length && (
        <button type="button" className="btn btn-wide" onClick={onShowAll}>
          {t('home.showAll', { count: items.length })}
        </button>
      )}
      {boxes.length > 0 && (
        <Section title={`${t('home.boxes')} (${boxes.length})`}>
          <BoxRows boxes={boxes} info={info} />
        </Section>
      )}
    </>
  );
}

function Overview() {
  const { t, lang } = useI18n();
  const boxes = useLive(() => listBoxes(db), []);
  const recent = useLive(() => recentItems(db, RECENT), []);
  const info = useBoxInfo();
  const ready = boxes !== undefined && recent !== undefined && info !== undefined;
  useScrollRestore(ready);
  if (!ready) return null;

  const isEmpty = boxes.length === 0;
  return (
    <>
      <SyncNotice />
      <InstallCard hasData={!isEmpty} />
      {isEmpty ? (
        <FirstSteps />
      ) : (
        <>
          <BackupReminder />
          <Section title={`${t('home.boxes')} (${boxes.length})`}>
            <BoxRows boxes={byName(boxes, lang)} info={info} />
          </Section>
          {recent.length > 0 && (
            <Section title={t('home.recent')}>
              {recent.map((item) => (
                <ItemWithBoxRow key={item.id} item={item} />
              ))}
            </Section>
          )}
        </>
      )}
    </>
  );
}

function FirstSteps() {
  const { t } = useI18n();
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon name="box" />
      </span>
      <h2>{t('home.emptyTitle')}</h2>
      <p>{t('home.emptyText')}</p>
      <Link to={paths.newBox} className="btn btn-primary">
        {t('home.emptyAction')}
      </Link>
      <Link to={paths.settings} className="btn btn-quiet">
        {t('home.emptyRestore')}
      </Link>
    </div>
  );
}

function BackupReminder() {
  const { t } = useI18n();
  const [due, setDue] = useState(false);
  const status = useSyncStatus();
  const isSync = isSetUp(status);
  useEffect(() => {
    if (isSync === undefined) return;
    let closed = false;
    const check = () =>
      isBackupReminderDue(db).then(
        (value) => closed || setDue(value),
        () => undefined,
      );
    // After weeks without the app, automatic backup first needs a moment to succeed again.
    const timer = setTimeout(check, isSync ? SYNC_HEAD_START : 0);
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [isSync, status.lastSuccessAt]);
  if (!due) return null;
  return (
    <div className="notice notice-row">
      <span>{t('backup.reminder')}</span>
      <Link to={paths.settings} className="btn">
        {t('backup.reminderAction')}
      </Link>
    </div>
  );
}
