import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWorker extends EventTarget {
  messages: unknown[] = [];
  constructor(public state: string, private readonly onSkip = (_worker: FakeWorker) => undefined as void) {
    super();
  }
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
  postMessage(message: unknown) {
    this.messages.push(message);
    this.onSkip(this);
  }
}

const activates = (worker: FakeWorker) => void setTimeout(() => worker.become('activated'), 20);

describe('changing to a new version', () => {
  const reload = vi.fn();
  let update: typeof import('../src/platform/update');
  const register = (registration: object | undefined) => vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => registration } });

  beforeEach(async () => {
    vi.stubGlobal('window', { location: { reload } });
    // It remembers that the page is about to reload.
    vi.resetModules();
    update = await import('../src/platform/update');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    reload.mockReset();
  });

  it('reloads once, when the waiting version is active', async () => {
    const states: string[] = [];
    const waiting = new FakeWorker('installed', activates);
    reload.mockImplementation(() => states.push(waiting.state));
    register({ waiting });
    await Promise.all([update.applyUpdate(), update.applyUpdate()]);
    expect(waiting.messages[0]).toEqual({ type: 'SKIP_WAITING' });
    expect(states).toEqual(['activated']);
  });

  it('reloads also when another tab was faster or nothing happens', async () => {
    register({ waiting: null });
    await update.applyUpdate();
    expect(reload).toHaveBeenCalledTimes(1);

    vi.resetModules();
    update = await import('../src/platform/update');
    register({ waiting: new FakeWorker('installed') });
    await update.applyUpdate(30);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('installs a new version from the server before it reloads a broken page', async () => {
    const worker = new FakeWorker('installing', activates);
    const registration = {
      installing: null as FakeWorker | null,
      waiting: null as FakeWorker | null,
      update: async () => {
        registration.installing = worker;
        setTimeout(() => {
          registration.installing = null;
          registration.waiting = worker;
          worker.become('installed');
        }, 20);
      },
    };
    register(registration);
    await update.reloadNewest();
    expect(worker.state).toBe('activated');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('activates a waiting version and reloads when the server cannot be reached', async () => {
    const waiting = new FakeWorker('installed', activates);
    register({ installing: null, waiting, update: () => Promise.reject(new TypeError('offline')) });
    await update.reloadNewest();
    expect(waiting.state).toBe('activated');
    expect(reload).toHaveBeenCalledTimes(1);

    vi.resetModules();
    update = await import('../src/platform/update');
    register({ installing: null, waiting: null, update: () => new Promise(() => undefined) });
    await update.reloadNewest({ check: 30, all: 1000 });
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('waits with the reload for another tab until the form is left', () => {
    let path = '/box/1/edit';
    const listeners = new Set<() => void>();
    const router = {
      guarded: true,
      getPath: () => path,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    };
    const notify = () => listeners.forEach((listener) => listener());
    update.reloadAfterForm(router);
    notify();
    // Saved, but the browser is still on its way back.
    router.guarded = false;
    notify();
    expect(reload).not.toHaveBeenCalled();
    path = '/box/1';
    notify();
    notify();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads for another tab at once when no form is open', () => {
    update.reloadAfterForm({ guarded: false, getPath: () => '/settings', subscribe: () => () => undefined });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads without a service worker', async () => {
    vi.stubGlobal('navigator', {});
    await update.reloadNewest();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
