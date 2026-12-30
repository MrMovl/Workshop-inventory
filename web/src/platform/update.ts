// Switching to a new version. The service worker is watched here and not through the plugin, which
// reloads only pages the old service worker controls. In the session after the installation none does.

import { isForm, parseRoute } from '../router/routes';
import type { Router } from '../router/Router';

let reloading = false;

/** Reloads the page, however many reasons there are at the same time. */
export function reloadOnce(): void {
  if (reloading) return;
  reloading = true;
  window.location.reload();
}

/** Another tab has activated a new version: reloads this page too, but only after an open form is left. */
export function reloadAfterForm(router: Pick<Router, 'guarded' | 'getPath' | 'subscribe'>): void {
  const inForm = () => router.guarded || isForm(parseRoute(router.getPath()));
  if (!inForm()) return reloadOnce();
  const stop = router.subscribe(() => {
    if (inForm()) return;
    stop();
    reloadOnce();
  });
}

const getRegistration = async () => ('serviceWorker' in navigator ? navigator.serviceWorker.getRegistration() : undefined);

/** Activates the waiting version, if there is one, and reloads the page. */
export async function applyUpdate(patience = 5000): Promise<void> {
  await within(patience, async () => activateWaiting(await getRegistration()));
  reloadOnce();
}

/**
 * Reloads a page that no longer works, into a newer version if the server has one. Without a
 * connection it is just a reload.
 */
export async function reloadNewest(patience = { check: 3000, all: 10_000 }): Promise<void> {
  await within(patience.all, async () => {
    const registration = await getRegistration();
    if (!registration) return;
    await within(patience.check, () => registration.update());
    if (registration.installing) await reaches(registration.installing, 'installed');
    await activateWaiting(registration);
  });
  reloadOnce();
}

async function activateWaiting(registration: ServiceWorkerRegistration | undefined): Promise<void> {
  const worker = registration?.waiting;
  if (!worker) return;
  const activated = reaches(worker, 'activated');
  worker.postMessage({ type: 'SKIP_WAITING' });
  await activated;
}

/** Waits until the worker is in this state, or is given up. */
function reaches(worker: ServiceWorker, state: 'installed' | 'activated'): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (worker.state !== state && worker.state !== 'redundant') return;
      worker.removeEventListener('statechange', check);
      resolve();
    };
    worker.addEventListener('statechange', check);
    check();
  });
}

/** Waits for the action, but not longer than `ms`, and not for its error. */
async function within(ms: number, action: () => Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise((resolve) => (timer = setTimeout(resolve, ms)));
  await Promise.race([action().catch(() => undefined), timeout]);
  clearTimeout(timer);
}
