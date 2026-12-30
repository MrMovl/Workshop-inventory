/** The app version of this build (`0.1.0+abc1234`), from the meta tag the build writes (scripts/version-plugin.mjs). */
export function appVersion(doc: Pick<Document, 'querySelector'> | undefined = typeof document === 'undefined' ? undefined : document): string | undefined {
  const content = doc?.querySelector('meta[name="app-version"]')?.getAttribute('content');
  return content || undefined;
}
