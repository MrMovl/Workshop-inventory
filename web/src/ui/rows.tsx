import { useI18n } from '../i18n';
import { Link, paths } from '../router';
import type { Box, Category, Item, ItemWithBox } from '../storage';
import { Icon } from './Icon';
import { Thumb } from './Photo';

/** An item with the box it is in, for search results and recent items. */
export function ItemWithBoxRow({ item }: { item: ItemWithBox }) {
  return (
    <li>
      <Link to={paths.item(item.id)} className="row">
        <span className="row-text">
          <span className="row-name">{item.name}</span>
          <span className="row-box">
            <Icon name="box" />
            <span>{item.boxName}</span>
          </span>
        </span>
        <Amount amount={item.amount} />
        <Thumb photoId={item.photoId} />
      </Link>
    </li>
  );
}

/** An item in the list of its box. */
export function ItemRow({ item }: { item: Item }) {
  return (
    <li>
      <Link to={paths.item(item.id)} className="row">
        <span className="row-text">
          <span className="row-name">{item.name}</span>
          {item.description && <span className="row-detail">{item.description}</span>}
        </span>
        <Amount amount={item.amount} />
        <Thumb photoId={item.photoId} />
      </Link>
    </li>
  );
}

function Amount({ amount }: { amount: number }) {
  const { t, lang } = useI18n();
  return (
    <span className="amount">
      <span className="sr-only">{t('item.amount')} </span>
      {amount.toLocaleString(lang)}
      <span aria-hidden="true">×</span>
    </span>
  );
}

export function BoxRow({ box, category, items }: { box: Box; category: Category | undefined; items: number }) {
  const { count } = useI18n();
  return (
    <li>
      <Link to={paths.box(box.id)} className="row row-of-box" style={{ borderLeftColor: category?.color ?? 'transparent' }}>
        <span className="row-text">
          <span className="row-name">{box.name}</span>
          <span className="row-detail">
            {count('count.items', items)}
            {category && ` · ${category.name}`}
          </span>
        </span>
        <Thumb photoId={box.photoId} />
        <Icon name="forward" />
      </Link>
    </li>
  );
}

export function CategoryTag({ category }: { category: Category }) {
  return (
    <span className="tag">
      <span className="dot" style={{ background: category.color }} />
      {category.name}
    </span>
  );
}
