import { useMemo } from 'react';
import { useI18n } from '../i18n';
import { drawQr } from '../platform/qr';
import { connectLink, formatCode } from '../sync';
import { CopyButton } from '../ui/CopyButton';
import { Dialog } from '../ui/Dialog';

/** Shows the code of the space, to connect another device. */
export function CodeDialog({ code, onClose }: { code: string; onClose: () => void }) {
  const { t } = useI18n();
  const qr = useMemo(() => drawQr(connectLink(code)), [code]);
  return (
    <Dialog title={t('code.title')} onClose={onClose}>
      <p>{t('code.how')}</p>
      <svg className="qr" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={t('code.qr')} shapeRendering="crispEdges">
        <path fill="#fff" d={`M0 0h${qr.size}v${qr.size}H0z`} />
        <path fill="#000" d={qr.path} />
      </svg>
      <p className="code">{formatCode(code)}</p>
      <CopyButton text={formatCode(code)} label={t('code.copy')} />
      <p>
        <strong>{t('code.key')}</strong>
      </p>
      <p>{t('code.oneDevice')}</p>
    </Dialog>
  );
}
