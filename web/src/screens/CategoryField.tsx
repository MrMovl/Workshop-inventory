import { useId, useState } from 'react';
import { useI18n } from '../i18n';
import { type Category, db, listCategories, useLive } from '../storage';
import { Icon } from '../ui/Icon';
import { CategoryDialog } from './CategoryDialog';

/** Chooses the category of a box. Categories are created and changed on the spot. */
export function CategoryField({ value, onChange }: { value: number | null; onChange: (id: number | null) => void }) {
  const { t } = useI18n();
  const group = useId();
  const categories = useLive(() => listCategories(db), []);
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const selected = categories?.find((category) => category.id === value);
  return (
    <fieldset className="field">
      <legend className="field-label">{t('category.label')}</legend>
      <div className="chips">
        {[null, ...(categories ?? [])].map((category) => (
          <label key={category?.id ?? 0} className="chip">
            <input type="radio" name={group} checked={value === (category?.id ?? null)} onChange={() => onChange(category?.id ?? null)} />
            {category && <span className="dot" style={{ background: category.color }} />}
            <span className="clamp">{category?.name ?? t('category.none')}</span>
          </label>
        ))}
        <button type="button" className="chip chip-new" onClick={() => setEditing('new')}>
          <Icon name="plus" />
          {t('category.new')}
        </button>
      </div>
      {selected && (
        <button type="button" className="btn btn-quiet btn-link" onClick={() => setEditing(selected)}>
          <span className="clamp">{t('category.editNamed', { name: selected.name })}</span>
        </button>
      )}
      {editing && (
        <CategoryDialog
          category={editing === 'new' ? null : editing}
          onSaved={(id) => {
            onChange(id);
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </fieldset>
  );
}
