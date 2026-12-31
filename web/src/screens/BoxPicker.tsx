import { useState } from 'react';
import { byName } from '../forms';
import { useI18n } from '../i18n';
import { type Box, createBox, db, filterByText, LIMITS, listBoxes, useLive } from '../storage';
import { Dialog } from '../ui/Dialog';
import { ErrorText, TextField } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { useAction } from '../ui/useAction';

interface Props {
  currentId: number | null;
  onPick: (box: Pick<Box, 'id' | 'name'>) => void;
  onClose: () => void;
}

/** Chooses a box from an alphabetical list, or creates one by its name without leaving the form. */
export function BoxPicker({ currentId, onPick, onClose }: Props) {
  const { t, lang } = useI18n();
  const boxes = useLive(() => listBoxes(db), []);
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  if (!boxes) return null;

  const isFirst = boxes.length === 0;
  const name = text.trim();
  const matches = filterByText(byName(boxes, lang), text);
  const canCreate = name !== '' && !matches.some((box) => box.name.toLowerCase() === name.toLowerCase());
  const create = () =>
    run(async () => {
      onPick({ id: await createBox(db, { name }), name });
      return 'left';
    });
  return (
    <Dialog title={t(isFirst ? 'picker.firstTitle' : 'picker.title')} onClose={onClose}>
      <TextField
        label={t(isFirst ? 'picker.firstName' : 'picker.search')}
        placeholder={isFirst ? t('box.namePlaceholder') : undefined}
        maxLength={LIMITS.name}
        value={text}
        onChange={setText}
      />
      <ErrorText>{error && t(error)}</ErrorText>
      {(canCreate || isFirst) && (
        <button type="button" className="btn btn-primary btn-wide" disabled={busy || !name} onClick={() => void create()}>
          <Icon name="plus" />
          <span className="clamp">{name ? t('picker.create', { name }) : t('picker.createEmpty')}</span>
        </button>
      )}
      {matches.length > 0 && (
        <ul className="list dialog-list">
          {matches.map((box) => (
            <li key={box.id}>
              <button type="button" className="row" disabled={busy} onClick={() => onPick(box)}>
                <span className="row-text">
                  <span className="row-name">{box.name}</span>
                  {box.description && <span className="row-detail">{box.description}</span>}
                </span>
                {box.id === currentId && (
                  <span className="current">
                    <Icon name="check" />
                    <span className="sr-only">{t('picker.current')}</span>
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!isFirst && !name && <p className="hint">{t('picker.hint')}</p>}
    </Dialog>
  );
}
