import { type FormEvent, useRef, useState } from 'react';
import { changedFields, isChanged } from '../forms';
import { useI18n } from '../i18n';
import { paths, router, showsDeleted, useLeaveGuard } from '../router';
import { type Box, createBox, db, deleteBox, getBox, LIMITS, listItemsOfBox, updateBox, useLive } from '../storage';
import { ConfirmDialog } from '../ui/Dialog';
import { ErrorText, TextArea, TextField } from '../ui/Field';
import { type PhotoChange, PhotoField } from '../ui/PhotoField';
import { NotFoundScreen, Screen } from '../ui/Screen';
import { showToast } from '../ui/toast';
import { useAction } from '../ui/useAction';
import { useOnce } from '../ui/useOnce';
import { CategoryField } from './CategoryField';

/** Creates a box (id null) or edits one. */
export function BoxFormScreen({ id }: { id: number | null }) {
  const start = useOnce(async () => (id === null ? 'new' : getBox(db, id)));
  if (start === undefined) return null;
  if (start === null) return <NotFoundScreen />;
  return <BoxForm box={start === 'new' ? null : start} />;
}

function BoxForm({ box }: { box: Box | null }) {
  const { t } = useI18n();
  const start = { name: box?.name ?? '', description: box?.description ?? '', categoryId: box?.categoryId ?? null, photo: undefined };
  const [name, setName] = useState(start.name);
  const [description, setDescription] = useState(start.description);
  const [categoryId, setCategoryId] = useState(start.categoryId);
  const [photo, setPhoto] = useState<PhotoChange>();
  const [photoBusy, setPhotoBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { busy, error, setError, run } = useAction();
  const form = useRef<HTMLFormElement>(null);
  const values = { name, description, categoryId, photo };
  useLeaveGuard(photoBusy || isChanged<typeof values>(start, values));

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setChecked(true);
      form.current?.querySelector('input')?.focus();
      return;
    }
    const page = router.getPath();
    void run(async () => {
      const input = { name, description, categoryId, ...(photo !== undefined && { photo }) };
      if (box) await updateBox(db, box.id, changedFields(input, start, values), box.createdAt);
      const id = box?.id ?? (await createBox(db, input));
      showToast(t('common.saved', { name: name.trim() }));
      if (!router.finish(page)) return 'left';
      // A new box opens right away, ready for its first item.
      if (box) router.back();
      else router.replace(paths.box(id));
      return 'left';
    });
  };

  const remove = (box: Box) =>
    run(async () => {
      const page = router.getPath();
      const itemIds = (await listItemsOfBox(db, box.id)).map((item) => item.id);
      await deleteBox(db, box.id, box.createdAt);
      showToast(t('common.deleted', { name: box.name }));
      if (router.finish(page)) router.backPast((path) => showsDeleted(path, { boxId: box.id, itemIds }));
      return 'left';
    });

  const locked = busy || photoBusy;
  return (
    <form ref={form} noValidate onSubmit={save}>
      <Screen
        title={t(box ? 'nav.editBox' : 'nav.newBox')}
        action={
          <button type="submit" className="btn btn-primary" disabled={locked}>
            {t(busy ? 'common.saving' : 'common.save')}
          </button>
        }
      >
        <TextField
          label={t('box.name')}
          placeholder={t('box.namePlaceholder')}
          autoFocus={!box}
          maxLength={LIMITS.name}
          value={name}
          onChange={setName}
          error={checked && !name.trim() ? t('box.nameRequired') : null}
        />
        <CategoryField value={categoryId} onChange={setCategoryId} />
        <PhotoField storedId={box?.photoId ?? null} value={photo} onChange={setPhoto} busy={photoBusy} onBusy={setPhotoBusy} />
        <TextArea
          label={t('box.description')}
          placeholder={t('box.descriptionPlaceholder')}
          maxLength={LIMITS.description}
          value={description}
          onChange={setDescription}
        />
        <ErrorText>{error && !deleting && t(error)}</ErrorText>
        <div className="form-end">
          <button type="submit" className="btn btn-primary btn-wide" disabled={locked}>
            {t(busy ? 'common.saving' : 'common.save')}
          </button>
          {box && (
            <button type="button" className="btn btn-quiet btn-delete" disabled={locked} onClick={() => setDeleting(true)}>
              {t('box.delete')}
            </button>
          )}
        </div>
      </Screen>
      {deleting && box && (
        <DeleteBoxDialog
          box={box}
          busy={busy}
          error={error && t(error)}
          onConfirm={() => void remove(box)}
          onCancel={() => {
            setError(null);
            setDeleting(false);
          }}
        />
      )}
    </form>
  );
}

interface DeleteProps {
  box: Box;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

function DeleteBoxDialog({ box, ...rest }: DeleteProps) {
  const { t, count } = useI18n();
  const items = useLive(async () => (await listItemsOfBox(db, box.id)).length, [box.id]);
  if (items === undefined) return null;
  return (
    <ConfirmDialog title={t('box.deleteTitle')} confirm={t('common.delete')} {...rest}>
      <p>
        {items === 0
          ? t('box.deleteEmpty', { name: box.name })
          : t('box.deleteConfirm', { name: box.name, items: count('count.items', items) })}
      </p>
    </ConfirmDialog>
  );
}
