import { useState } from 'react';
import { useI18n } from '../i18n';
import { Link, paths } from '../router';
import { type Box, db, getBox, getItem, moveItem, useLive } from '../storage';
import { ErrorText } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { LargePhoto } from '../ui/Photo';
import { NotFoundScreen, Screen } from '../ui/Screen';
import { showToast } from '../ui/toast';
import { useAction } from '../ui/useAction';
import { BoxPicker } from './BoxPicker';

export function ItemScreen({ id }: { id: number }) {
  const { t, lang } = useI18n();
  const [picking, setPicking] = useState(false);
  const { busy, error, run } = useAction();
  const data = useLive(async () => {
    const item = await getItem(db, id);
    return item ? { item, box: await getBox(db, item.boxId) } : null;
  }, [id]);
  if (data === undefined) return null;
  if (data === null) return <NotFoundScreen />;

  const { item, box } = data;
  const move = (target: Pick<Box, 'id' | 'name'>) => {
    setPicking(false);
    if (target.id === item.boxId) return;
    void run(async () => {
      await moveItem(db, id, target.id);
      showToast(t('item.savedIn', { name: item.name, box: target.name }));
    });
  };
  return (
    <Screen
      action={
        <Link to={paths.editItem(id)} className="btn">
          {t('common.edit')}
        </Link>
      }
    >
      <LargePhoto photoId={item.photoId} name={item.name} />
      <h1 className="detail-title">{item.name}</h1>
      {box && (
        <Link to={paths.box(box.id)} className="where">
          <Icon name="box" />
          <span className="row-text">
            <span className="row-detail">{t('item.inBox')}</span>
            <span className="row-name">{box.name}</span>
          </span>
          <Icon name="forward" />
        </Link>
      )}
      <button type="button" className="btn btn-wide" disabled={busy} onClick={() => setPicking(true)}>
        {t('item.move')}
      </button>
      <ErrorText>{error && t(error)}</ErrorText>
      <dl className="facts">
        <dt>{t('item.amount')}</dt>
        <dd>{item.amount.toLocaleString(lang)}</dd>
        {item.description && (
          <>
            <dt>{t('item.description')}</dt>
            <dd className="description">{item.description}</dd>
          </>
        )}
      </dl>
      {picking && <BoxPicker currentId={item.boxId} onPick={move} onClose={() => setPicking(false)} />}
    </Screen>
  );
}
