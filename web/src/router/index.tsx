import { type ComponentProps, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Router } from './Router';

export * from './routes';

export const router = new Router(window);

export const usePath = () => useSyncExternalStore(router.subscribe, router.getPath);
export const useIsHeld = () => useSyncExternalStore(router.subscribe, router.isHeld);

/** A link to a page of the app. */
export function Link({ to, ...rest }: { to: string } & Omit<ComponentProps<'a'>, 'href' | 'onClick'>) {
  return (
    <a
      {...rest}
      href={`#${to}`}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        router.navigate(to);
      }}
    />
  );
}

/** Asks before the page is left while `dirty`. */
export function useLeaveGuard(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    router.guarded = true;
    const warn = (event: BeforeUnloadEvent) => {
      if (router.guarded) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      router.guarded = false;
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty]);
}

/** Scrolls to the top, or on the way back to where the page was, once its content is there. */
export function useScrollRestore(ready: boolean): void {
  const done = useRef(false);
  useLayoutEffect(() => {
    if (!ready || done.current) return;
    done.current = true;
    window.scrollTo(0, router.savedScroll);
  }, [ready]);
}
