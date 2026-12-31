import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Router } from '../src/router/Router';
import { parentPath, parseRoute, showsDeleted } from '../src/router/routes';

/** A window with a history that behaves like the browser's: go() moves first and tells later. */
function fakeWindow(hash = '') {
  const entries: { state: unknown; hash: string }[] = [{ state: null, hash }];
  let index = 0;
  let onPop = () => undefined as void;
  const win = {
    scrollY: 0,
    location: { get hash() { return entries[index]!.hash; } },
    history: {
      scrollRestoration: 'auto',
      get state() { return entries[index]!.state; },
      pushState(state: unknown, _: string, url: string) {
        entries.splice(++index, entries.length, { state, hash: url });
      },
      replaceState(state: unknown, _: string, url?: string) {
        entries[index] = { state, hash: url ?? entries[index]!.hash };
      },
      go(delta: number) {
        if (!entries[index + delta]) return;
        index += delta;
        queueMicrotask(() => onPop());
      },
    },
    addEventListener: (_: string, listener: () => void) => void (onPop = listener),
  };
  return { win: win as unknown as Window, setScroll: (y: number) => (win.scrollY = y), hash: () => entries[index]!.hash, go: win.history.go };
}

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('routes', () => {
  it('reads paths', () => {
    expect(parseRoute('/')).toEqual({ name: 'home' });
    expect(parseRoute('')).toEqual({ name: 'home' });
    expect(parseRoute('/box/new')).toEqual({ name: 'boxNew' });
    expect(parseRoute('/box/12')).toEqual({ name: 'box', id: 12 });
    expect(parseRoute('/item/5/edit')).toEqual({ name: 'itemEdit', id: 5 });
    expect(parseRoute('/item/new?box=12')).toEqual({ name: 'itemNew', boxId: 12 });
    expect(parseRoute('/connect')).toEqual({ name: 'connect' });
    expect(parseRoute('/item/new?box=x')).toEqual({ name: 'itemNew', boxId: null });
  });

  it.each(['/box', '/box/0', '/box/1e3', '/box/1/delete', '/box/1/edit/2', '/other', '/settings/x'])('does not know %s', (path) => {
    expect(parseRoute(path)).toEqual({ name: 'notFound' });
  });

  it('knows the page above', () => {
    expect(parentPath({ name: 'boxEdit', id: 3 })).toBe('/box/3');
    expect(parentPath({ name: 'itemNew', boxId: 3 })).toBe('/box/3');
    expect(parentPath({ name: 'item', id: 3 })).toBe('/');
  });
});

describe('router', () => {
  let fake: ReturnType<typeof fakeWindow>;
  let router: Router;
  beforeEach(() => {
    fake = fakeWindow();
    router = new Router(fake.win);
  });

  it('goes forward and back and remembers the scroll position', async () => {
    fake.setScroll(300);
    router.navigate('/box/1');
    expect(fake.hash()).toBe('#/box/1');
    expect(router.savedScroll).toBe(0);
    router.back();
    await settle();
    expect(router.getPath()).toBe('/');
    expect(router.savedScroll).toBe(300);
  });

  it('goes back only once on a double tap', async () => {
    router.navigate('/box/1');
    router.navigate('/item/1');
    router.back();
    router.back();
    await settle();
    expect(router.getPath()).toBe('/box/1');
  });

  it('leads to the page above when opened directly', () => {
    router = new Router(fakeWindow('#/box/4/edit').win);
    router.back();
    expect(router.getPath()).toBe('/box/4');
  });

  it('keeps the way back over a reload', async () => {
    router.navigate('/box/1');
    router = new Router(fake.win);
    router.back();
    await settle();
    expect(router.getPath()).toBe('/');
  });

  it('skips the pages of a deleted box and its items', async () => {
    router.navigate('/item/7');
    router.navigate('/box/1');
    router.navigate('/box/1/edit');
    router.backPast((path) => showsDeleted(path, { boxId: 1, itemIds: [7] }));
    await settle();
    expect(router.getPath()).toBe('/');
  });

  it('goes home when only deleted pages are behind', () => {
    router = new Router(fakeWindow('#/box/1/edit').win);
    router.backPast((path) => showsDeleted(path, { boxId: 1, itemIds: [] }));
    expect(router.getPath()).toBe('/');
  });

  it('holds the browser back while there is unsaved input', async () => {
    router.navigate('/box/new');
    router.guarded = true;
    fake.go(-1);
    await settle();
    expect(router.getPath()).toBe('/box/new');
    expect(fake.hash()).toBe('#/box/new');
    expect(router.isHeld()).toBe(true);

    router.stay();
    expect(router.isHeld()).toBe(false);
    router.back();
    expect(router.isHeld()).toBe(true);
    expect(router.getPath()).toBe('/box/new');

    router.discard();
    await settle();
    expect(router.getPath()).toBe('/');
    expect(router.isHeld()).toBe(false);
  });

  it('does not ask any more when the input was saved after going back', async () => {
    router.navigate('/box/new');
    router.guarded = true;
    router.back();
    expect(router.isHeld()).toBe(true);
    expect(router.finish('/box/new')).toBe(true);
    expect(router.isHeld()).toBe(false);
    router.replace('/box/1');
    expect(router.getPath()).toBe('/box/1');
  });

  it('tells a page that was left while saving not to navigate', async () => {
    router.navigate('/settings');
    router.navigate('/box/new');
    router.guarded = true;
    router.back();
    router.discard();
    await settle();
    expect(router.finish('/box/new')).toBe(false);
    expect(router.getPath()).toBe('/settings');
  });

  it('takes the code out of a link before anything is stored', () => {
    const { win, hash } = fakeWindow('#/connect/ABCDE-FGHJK-MNPQR-STVWX');
    const router = new Router(win);
    expect(router.getPath()).toBe('/connect');
    expect(router.linkCode).toBe('ABCDE-FGHJK-MNPQR-STVWX');
    expect(hash()).toBe('#/connect');
    expect(JSON.stringify(win.history.state)).not.toContain('ABCDE');
    router.back();
    expect(router.getPath()).toBe('/settings');
  });

  it('takes the code out of a link opened while the app runs', async () => {
    const { win, hash } = fakeWindow('#/settings');
    const router = new Router(win);
    win.history.pushState(null, '', '#/connect/abc');
    win.history.pushState(null, '', '#/x');
    win.history.go(-1);
    await settle();
    expect(router.getPath()).toBe('/connect');
    expect(router.linkCode).toBe('abc');
    expect(hash()).toBe('#/connect');
    expect(JSON.stringify(win.history.state)).not.toContain('abc');
  });

  it('tells its listeners', () => {
    const listener = vi.fn();
    const stop = router.subscribe(listener);
    router.navigate('/settings');
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    router.navigate('/box/1');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
