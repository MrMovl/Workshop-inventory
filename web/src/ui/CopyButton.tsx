import { useState } from 'react';
import { useI18n } from '../i18n';

/** Copies a text and says so. The text should also be on the page, in case copying is not allowed. */
export function CopyButton({ text, label, primary = false }: { text: string; label: string; primary?: boolean }) {
  const { t } = useI18n();
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  const copy = async () => {
    setResult(null);
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  };
  return (
    <>
      <button type="button" className={`btn btn-wide ${primary ? 'btn-primary' : ''}`} onClick={() => void copy()}>
        {label}
      </button>
      <p role="status" className={result ? 'hint' : 'sr-only'}>
        {result && t(result === 'copied' ? 'copy.done' : 'copy.failed')}
      </p>
    </>
  );
}
