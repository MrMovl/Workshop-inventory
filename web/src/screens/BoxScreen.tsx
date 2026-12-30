import { useI18n } from '../i18n';
import { Link, paths } from '../router';
import { db, getBox, getCategory, listItemsOfBox, useLive } from '../storage';
import { Icon } from '../ui/Icon';
import { LargePhoto } from '../ui/Photo';
import { CategoryTag, ItemRow } from '../ui/rows';
import { NotFoundScreen, Screen } from '../ui/Screen';

export function BoxScreen({ id }: { id: number }) {
  const { t, count } = useI18n();
  const data = useLive(async () => {
    const box = await getBox(db, id);
    if (!box) return null;
    const [items, category] = await Promise.all([listItemsOfBox(db, id), box.categoryId === null ? undefined : getCategory(db, box.categoryId)]);
    return { box, items, category };
  }, [id]);
  if (data === undefined) return null;
  if (data === null) return <NotFoundScreen />;

  const { box, items, category } = data;
  return (
    <Screen
      action={
        <Link to={paths.editBox(id)} className="btn">
          {t('common.edit')}
        </Link>
      }
      bottom={
        <Link to={paths.newItem(id)} className="btn btn-primary">
          <Icon name="plus" />
          {t('box.addItem')}
        </Link>
      }
    >
      <LargePhoto photoId={box.photoId} name={box.name} />
      <h1 className="detail-title">{box.name}</h1>
      {category && <CategoryTag category={category} />}
      {box.description && <p className="description">{box.description}</p>}
      <section>
        <h2 className="section-title">
          {t('box.contents')}
          {items.length > 0 && ` · ${count('count.items', items.length)}`}
        </h2>
        {items.length === 0 ? (
          <p className="empty">{t('box.empty')}</p>
        ) : (
          <ul className="list">
            {items.map((item) => (
              <ItemRow key={item.id} item={item} />
            ))}
          </ul>
        )}
      </section>
    </Screen>
  );
}
