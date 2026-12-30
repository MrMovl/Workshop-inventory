import { useRegisterSW } from 'virtual:pwa-register/react';
import { applyUpdate } from './update';

/**
 * Registers the service worker and reports a waiting new version. Use it once, in UpdateBanner.
 */
export function useAppUpdate() {
  const {
    needRefresh: [updateReady, setUpdateReady],
    offlineReady: [offlineReady, setOfflineReady],
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => void registration.update().catch(() => undefined);
      setInterval(check, 60 * 60 * 1000);
      // The timer does not run while the phone keeps the app suspended.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
    },
  });
  return {
    updateReady,
    offlineReady,
    /** Activates the new version and reloads the page. Unsaved form input is lost. */
    applyUpdate: () => void applyUpdate(),
    dismiss: () => {
      setUpdateReady(false);
      setOfflineReady(false);
    },
  };
}
