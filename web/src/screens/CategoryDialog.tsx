import { useId, useState } from 'react';
import { type MessageKey, useI18n } from '../i18n';
import { type Category, createCategory, db, deleteCategory, LIMITS, updateCategory } from '../storage';
import { categoryPalette } from '../theme';
import { ConfirmDialog, Dialog } from '../ui/Dialog';
import { ErrorText, TextField } from '../ui/Field';
import { useAction } from '../ui/useAction';

/** In the order of categoryPalette. */
const COLOR_NAMES: readonly MessageKey[] = [
  'color.tomato',
  'color.amber',
  'color.mustard',
  'color.citron',
  'color.moss',
  'color.teal',
  'color.steel',
  'color.indigo',
  'color.plum',
  'color.brick',
  'color.walnut',
  'color.slate',
];

interface Props {
  /** Null for a new one. */
  category: Category | null;
  /** The id to select now, null after deleting. */
  onSaved: (id: number | null) => void;
  onClose: () => void;
}

export function CategoryDialog({ category, onSaved, onClose }: Props) {
  const { t } = useI18n();
  const [name, setName] = useState(category?.name ?? '');
  const [color, setColor] = useState<string>(category?.color ?? categoryPalette[0]);
  const [checked, setChecked] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { busy, error, run } = useAction();

  const save = () => {
    if (!name.trim()) return setChecked(true);
    void run(async () => {
      if (category) await updateCategory(db, category.id, { name, color });
      onSaved(category?.id ?? (await createCategory(db, { name, color })));
      return 'left';
    });
  };

  if (deleting && category) {
    return (
      <ConfirmDialog
        title={t('category.deleteTitle')}
        confirm={t('common.delete')}
        busy={busy}
        error={error && t(error)}
        onConfirm={() =>
          void run(async () => {
            await deleteCategory(db, category.id);
            onSaved(null);
            return 'left';
          })
        }
        onCancel={() => setDeleting(false)}
      >
        <p>{t('category.deleteConfirm', { name: category.name })}</p>
      </ConfirmDialog>
    );
  }
  return (
    <Dialog title={t(category ? 'category.edit' : 'category.new')} onClose={onClose}>
      <TextField
        label={t('category.name')}
        placeholder={t('category.namePlaceholder')}
        maxLength={LIMITS.name}
        value={name}
        onChange={setName}
        error={checked && !name.trim() ? t('category.nameRequired') : null}
      />
      <ColorField value={color} stored={category?.color} onChange={setColor} />
      <ErrorText>{error && t(error)}</ErrorText>
      <div className="dialog-actions">
        {category && (
          <button type="button" className="btn btn-quiet btn-delete" disabled={busy} onClick={() => setDeleting(true)}>
            {t('category.delete')}
          </button>
        )}
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>
          {t(busy ? 'common.saving' : 'common.save')}
        </button>
      </div>
    </Dialog>
  );
}

function ColorField({ value, stored, onChange }: { value: string; stored: string | undefined; onChange: (color: string) => void }) {
  const { t } = useI18n();
  const group = useId();
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const colors: { color: string; label: MessageKey }[] = categoryPalette.map((color, i) => ({ color, label: COLOR_NAMES[i] ?? 'color.other' }));
  // A backup can bring a colour that is not in the palette.
  if (stored && !colors.some(({ color }) => same(color, stored))) colors.push({ color: stored, label: 'color.other' });
  return (
    <fieldset className="field">
      <legend className="field-label">{t('category.color')}</legend>
      <div className="swatches">
        {colors.map(({ color, label }) => (
          <label key={color} className="swatch" style={{ background: color }}>
            <input type="radio" name={group} aria-label={t(label)} checked={same(color, value)} onChange={() => onChange(color)} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}
