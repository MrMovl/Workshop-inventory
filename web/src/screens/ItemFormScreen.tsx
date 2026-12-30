import { type FormEvent, useId, useRef, useState } from 'react';
import { changedFields, isChanged, parseAmount, stepAmount } from '../forms';
import { useI18n } from '../i18n';
import { router, showsDeleted, useLeaveGuard } from '../router';
import { countBoxes, createItem, db, deleteItem, getBox, getItem, type Item, LIMITS, updateItem, useLive } from '../storage';
import { ConfirmDialog } from '../ui/Dialog';
import { closeKeyboardOnEnter, ErrorText, TextArea, TextField } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { type PhotoChange, PhotoField } from '../ui/PhotoField';
import { NotFoundScreen, Screen } from '../ui/Screen';
import { showToast } from '../ui/toast';
import { useAction } from '../ui/useAction';
import { useOnce } from '../ui/useOnce';
import { BoxPicker } from './BoxPicker';

/** Creates an item (id null), in `boxId` if given, or edits one. */
export function ItemFormScreen({ id, boxId }: { id: number | null; boxId: number | null }) {
  const start = useOnce(async () => {
    if (id !== null) return getItem(db, id);
    // The box may be gone when an old address is opened.
    return { boxId: boxId !== null && (await getBox(db, boxId)) ? boxId : null };
  });
  if (start === undefined) return null;
  if (start === null) return <NotFoundScreen />;
  return 'id' in start ? <ItemForm item={start} startBoxId={start.boxId} /> : <ItemForm item={null} startBoxId={start.boxId} />;
}

interface Values {
  name: string;
  amount: string;
  description: string;
  photo: PhotoChange;
  boxId: number | null;
}

function ItemForm({ item, startBoxId }: { item: Item | null; startBoxId: number | null }) {
  const { t } = useI18n();
  const [start, setStart] = useState<Values>({
    name: item?.name ?? '',
    amount: String(item?.amount ?? 1),
    description: item?.description ?? '',
    photo: undefined,
    boxId: startBoxId,
  });
  const [values, setValues] = useState(start);
  const [round, setRound] = useState(0);
  const [checked, setChecked] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [dialog, setDialog] = useState<'box' | 'delete' | null>(null);
  const { busy, error, setError, run } = useAction();
  const form = useRef<HTMLFormElement>(null);
  const dirty = photoBusy || isChanged(start, values);
  useLeaveGuard(dirty);

  const set = (patch: Partial<Values>) => setValues((old) => ({ ...old, ...patch }));
  const amount = parseAmount(values.amount);
  const focusFirst = (selector: string) => requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(selector)?.focus());

  const save = (andNext: boolean) => {
    const { boxId, photo } = values;
    const name = values.name.trim();
    if (!name || amount === null || boxId === null) {
      setChecked(true);
      focusFirst('[aria-invalid]');
      return;
    }
    const page = router.getPath();
    void run(async () => {
      const input = { boxId, name, amount, description: values.description, ...(photo !== undefined && { photo }) };
      if (item) await updateItem(db, item.id, changedFields(input, start, values), item.createdAt);
      else await createItem(db, input);
      // The item is saved: failing to read the name of its box must not look like an error.
      const box = item ? undefined : await getBox(db, boxId).catch(() => undefined);
      showToast(box ? t('item.savedIn', { name, box: box.name }) : t('common.saved', { name }));
      if (!router.finish(page)) return 'left';
      if (!andNext) {
        router.back();
        return 'left';
      }
      const next: Values = { name: '', amount: '1', description: '', photo: undefined, boxId };
      setRound((n) => n + 1);
      setStart(next);
      setValues(next);
      setChecked(false);
      window.scrollTo(0, 0);
      focusFirst('input');
    });
  };

  const remove = () =>
    run(async () => {
      if (!item) return;
      const page = router.getPath();
      await deleteItem(db, item.id, item.createdAt);
      showToast(t('common.deleted', { name: item.name }));
      if (router.finish(page)) router.backPast((path) => showsDeleted(path, { itemIds: [item.id] }));
      return 'left';
    });

  const locked = busy || photoBusy;
  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        save(false);
      }}
    >
      <Screen
        title={t(item ? 'nav.editItem' : 'nav.newItem')}
        action={
          <button type="submit" className="btn btn-primary" disabled={locked}>
            {t(busy ? 'common.saving' : 'common.save')}
          </button>
        }
      >
        <TextField
          label={t('item.name')}
          placeholder={t('item.namePlaceholder')}
          autoFocus={!item}
          maxLength={LIMITS.name}
          value={values.name}
          onChange={(name) => set({ name })}
          error={checked && !values.name.trim() ? t('item.nameRequired') : null}
        />
        <BoxField boxId={values.boxId} missing={checked && values.boxId === null} onOpen={() => setDialog('box')} />
        <AmountField value={values.amount} onChange={(text) => set({ amount: text })} wrong={checked && amount === null} />
        <PhotoField
          key={round}
          storedId={item?.photoId ?? null}
          value={values.photo}
          onChange={(photo) => set({ photo })}
          busy={photoBusy}
          onBusy={setPhotoBusy}
        />
        <TextArea
          label={t('item.description')}
          placeholder={t('item.descriptionPlaceholder')}
          maxLength={LIMITS.description}
          value={values.description}
          onChange={(description) => set({ description })}
        />
        <ErrorText>{error && dialog !== 'delete' && t(error)}</ErrorText>
        <div className="form-end">
          <button type="submit" className="btn btn-primary btn-wide" disabled={locked}>
            {t(busy ? 'common.saving' : 'common.save')}
          </button>
          {item ? (
            <button type="button" className="btn btn-quiet btn-delete" disabled={locked} onClick={() => setDialog('delete')}>
              {t('item.delete')}
            </button>
          ) : (
            <button type="button" className="btn btn-wide" disabled={locked} onClick={() => save(true)}>
              {t('item.saveAndNext')}
            </button>
          )}
        </div>
      </Screen>
      {dialog === 'box' && (
        <BoxPicker
          currentId={values.boxId}
          onPick={(box) => {
            set({ boxId: box.id });
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'delete' && item && (
        <ConfirmDialog
          title={t('item.deleteTitle')}
          confirm={t('common.delete')}
          busy={busy}
          error={error && t(error)}
          onConfirm={() => void remove()}
          onCancel={() => {
            setError(null);
            setDialog(null);
          }}
        >
          <p>{t('item.deleteConfirm', { name: item.name })}</p>
        </ConfirmDialog>
      )}
    </form>
  );
}

function BoxField({ boxId, missing, onOpen }: { boxId: number | null; missing: boolean; onOpen: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const data = useLive(async () => ({ box: boxId === null ? undefined : await getBox(db, boxId), boxes: await countBoxes(db) }), [boxId]);
  return (
    <div className="field">
      <span id={`${id}-label`} className="field-label">
        {t('item.box')}
      </span>
      <button
        type="button"
        id={id}
        className="input choose"
        aria-haspopup="dialog"
        aria-labelledby={`${id}-label ${id}`}
        aria-invalid={missing || undefined}
        aria-describedby={missing ? `${id}-error` : undefined}
        onClick={onOpen}
      >
        <Icon name="box" />
        <span className="clamp">{data && (data.box?.name ?? t(data.boxes === 0 ? 'item.firstBox' : 'item.chooseBox'))}</span>
        <Icon name="forward" />
      </button>
      <ErrorText id={`${id}-error`}>{missing && t('item.boxRequired')}</ErrorText>
    </div>
  );
}

function AmountField({ value, onChange, wrong }: { value: string; onChange: (value: string) => void; wrong: boolean }) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{t('item.amount')}</label>
      <div className="stepper">
        <button type="button" className="btn" aria-label={t('item.less')} onClick={() => onChange(stepAmount(value, -1))}>
          <Icon name="minus" />
        </button>
        <input
          id={id}
          className="input"
          inputMode="numeric"
          autoComplete="off"
          enterKeyHint="done"
          value={value}
          aria-invalid={wrong || undefined}
          aria-describedby={wrong ? `${id}-error` : undefined}
          onKeyDown={closeKeyboardOnEnter}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => onChange(event.target.value)}
        />
        <button type="button" className="btn" aria-label={t('item.more')} onClick={() => onChange(stepAmount(value, 1))}>
          <Icon name="plus" />
        </button>
      </div>
      <ErrorText id={`${id}-error`}>{wrong && t('item.amountError')}</ErrorText>
    </div>
  );
}
