import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectLang, loadLang, saveLang, translate } from '../src/i18n';
import { saveJsonFile } from '../src/platform/files';
import { canvasCodec, fitSize, type ImageCodec, MAX_PHOTO_BYTES, preparePhoto } from '../src/platform/image';
import { openPhotoUrl } from '../src/platform/photoUrl';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('photos', () => {
  it('fits the long side into 1280 px and never enlarges', () => {
    expect(fitSize(4000, 3000)).toEqual({ width: 1280, height: 960 });
    expect(fitSize(3000, 4000)).toEqual({ width: 960, height: 1280 });
    expect(fitSize(640, 480)).toEqual({ width: 640, height: 480 });
  });

  const codec = (size: (width: number, quality: number) => number): ImageCodec => ({
    decode: async () => ({ source: null, width: 4000, height: 3000 }),
    encode: async (_source, width, _height, quality) => new Blob([new Uint8Array(size(width, quality))], { type: 'image/jpeg' }),
  });

  it('gets a large photo below the limit', async () => {
    const result = await preparePhoto(new Blob(), codec((width, quality) => width * 1000 * quality));
    expect(result.size).toBeLessThanOrEqual(MAX_PHOTO_BYTES);
    expect(result.size).toBeGreaterThan(0);
  });

  it('reports a file that is no image', async () => {
    const broken: ImageCodec = { ...codec(() => 1), decode: () => Promise.reject(new Error('bad')) };
    await expect(preparePhoto(new Blob(), broken)).rejects.toMatchObject({ reason: 'decode' });
  });

  it('reads a photo as <img> when createImageBitmap fails', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new DOMException('', 'InvalidStateError')));
    vi.stubGlobal('Image', class { src = ''; naturalWidth = 40; naturalHeight = 30; decode = async () => undefined; });
    expect(await canvasCodec().decode(new Blob())).toMatchObject({ width: 40, height: 30 });
  });

  it('revokes the URL, also when closed before the photo is loaded', async () => {
    const open = new Set<string>();
    let n = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:${++n}`;
      open.add(url);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void open.delete(url));

    let shown: string | undefined;
    const close = openPhotoUrl(async () => new Blob(), (url) => (shown = url));
    await vi.waitFor(() => expect(shown).toBeDefined());
    expect(open).toEqual(new Set([shown]));
    close();
    expect(open.size).toBe(0);
    expect(shown).toBeUndefined();

    const load = Promise.resolve(new Blob());
    openPhotoUrl(() => load, (url) => (shown = url))();
    await load;
    expect(open.size).toBe(0);
    expect(shown).toBeUndefined();
  });
});

describe('saving a file', () => {
  const phone = (userAgent: string, share: (data: ShareData) => Promise<void>) => vi.stubGlobal('navigator', { userAgent, canShare: () => true, share });
  const iphone = (share: (data: ShareData) => Promise<void>) => phone('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', share);
  /** Collects the names of downloaded files. */
  const downloads = () => {
    const names: string[] = [];
    const link = { href: '', download: '', click: () => void names.push(link.download), remove: () => undefined };
    vi.stubGlobal('document', { createElement: () => link, body: { appendChild: () => undefined } });
    return names;
  };
  const domError = (name: string) => () => Promise.reject(new DOMException('', name));

  it('uses the share sheet on the iPhone and tells how it ended', async () => {
    const share = vi.fn(async (_data: ShareData) => undefined);
    iphone(share);
    expect(await saveJsonFile('a.json', new Blob(['{}']))).toBe('shared');
    expect(share.mock.calls[0]?.[0].files?.[0]).toMatchObject({ name: 'a.json', type: 'application/json' });
    iphone(domError('AbortError'));
    expect(await saveJsonFile('a.json', new Blob())).toBe('cancelled');
    iphone(domError('NotAllowedError'));
    expect(await saveJsonFile('a.json', new Blob())).toBe('blocked');
  });

  it('downloads when the share sheet is refused a second time', async () => {
    const names = downloads();
    iphone(domError('NotAllowedError'));
    expect(await saveJsonFile('a.json', new Blob(), true)).toBe('downloaded');
    expect(names).toEqual(['a.json']);
  });

  it('always downloads on Android, where Chrome refuses to share .json', async () => {
    const names = downloads();
    const share = vi.fn(domError('NotAllowedError'));
    phone('Mozilla/5.0 (Linux; Android 14; Pixel 7) Chrome/140.0.0.0 Mobile Safari/537.36', share);
    expect(await saveJsonFile('a.json', new Blob())).toBe('downloaded');
    expect(share).not.toHaveBeenCalled();
    expect(names).toEqual(['a.json']);
  });
});

describe('language', () => {
  it('takes the first known language of the browser', () => {
    expect(detectLang(['fr-FR', 'de-AT', 'en'])).toBe('de');
    expect(detectLang(['en-GB', 'de'])).toBe('en');
    expect(detectLang(['fr'])).toBe('en');
  });

  it('remembers the choice', () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) });
    vi.stubGlobal('navigator', { languages: ['de-DE'] });
    expect(loadLang()).toBe('de');
    saveLang('en');
    expect(loadLang()).toBe('en');
  });

  it('fills in values', () => {
    expect(translate('de', 'count.items.other', { count: 3 })).toBe('3 Artikel');
  });
});
