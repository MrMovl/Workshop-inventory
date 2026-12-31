import { paths, parentPath, parseRoute } from './routes';

/** Kept in history.state, so it survives a reload. */
interface EntryState {
  /** The paths from the first page of the app to this one. */
  stack: string[];
  /** Scroll position when the page was left forwards. */
  scroll: number;
}

type RouterWindow = Pick<Window, 'addEventListener' | 'history' | 'location' | 'scrollY'>;

/** A tap right after a "back" that is still under way would go back twice. */
const BACK_TIMEOUT = 500;

/**
 * Hash routes on top of the browser history. It knows the pages behind the current one, so a
 * deleted entry's pages can be skipped, and it holds back leaving while a form has unsaved input.
 */
export class Router {
  /** Set while the current page has unsaved input. */
  guarded = false;
  /**
   * The code from a link `#/connect/<code>`. It is kept only here: the address and the history get
   * the path without it at once. The connect page takes it and sets it to null.
   */
  linkCode: string | null = null;
  private entry: EntryState;
  private held: (() => void) | null = null;
  private returning = false;
  private goingBackSince = 0;
  private listeners = new Set<() => void>();

  constructor(private readonly win: RouterWindow) {
    win.history.scrollRestoration = 'manual';
    this.entry = readEntry(win.history.state) ?? { stack: [this.hashPath()], scroll: 0 };
    win.history.replaceState(this.entry, '', this.cleanUrl());
    win.addEventListener('popstate', this.onPopState);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** The path of the current page, for example `/box/12`. */
  getPath = (): string => this.entry.stack.at(-1) ?? paths.home;

  /** True while the user has to decide about unsaved input. */
  isHeld = (): boolean => this.held !== null;

  /** Where the current page was scrolled to when the user left it for another one. */
  get savedScroll(): number {
    return this.entry.scroll;
  }

  navigate(path: string): void {
    if (path === this.getPath()) return;
    // Following a link to the page one came from is the same as going back.
    if (path === this.entry.stack.at(-2)) return this.back();
    this.leave(() => {
      this.win.history.replaceState({ ...this.entry, scroll: this.win.scrollY }, '');
      this.entry = { stack: [...this.entry.stack, path], scroll: 0 };
      this.win.history.pushState(this.entry, '', `#${path}`);
    });
  }

  replace(path: string): void {
    this.leave(() => {
      this.entry = { stack: [...this.entry.stack.slice(0, -1), path], scroll: 0 };
      this.win.history.replaceState(this.entry, '', `#${path}`);
    });
  }

  back(): void {
    if (this.entry.stack.length < 2) return this.replace(parentPath(parseRoute(this.getPath())));
    if (Date.now() - this.goingBackSince < BACK_TIMEOUT) return;
    this.leave(() => this.go(-1));
  }

  /** Goes back to the last page that is not gone. */
  backPast(isGone: (path: string) => boolean): void {
    const { stack } = this.entry;
    let target = stack.length - 2;
    while (target >= 0 && isGone(stack[target] ?? '')) target--;
    if (target < 0) this.replace(paths.home);
    else this.leave(() => this.go(target - (stack.length - 1)));
  }

  /** The user gives up the unsaved input. */
  discard(): void {
    const action = this.held;
    this.held = null;
    this.guarded = false;
    action?.();
    this.notify();
  }

  /** The user keeps on editing. */
  stay(): void {
    this.held = null;
    this.notify();
  }

  /**
   * The page at `path` has saved its input, so there is nothing to ask about any more, also when
   * the user went back while it was saving. False if that page is no longer the current one: then
   * it must not navigate.
   */
  finish(path: string): boolean {
    if (path !== this.getPath()) return false;
    this.guarded = false;
    this.held = null;
    this.notify();
    return true;
  }

  /** Does something that ends the current page, but asks first while it has unsaved input. */
  leave(action: () => void): void {
    if (this.guarded) this.held = action;
    else action();
    this.notify();
  }

  private go(delta: number): void {
    this.goingBackSince = Date.now();
    this.win.history.go(delta);
  }

  private onPopState = () => {
    this.goingBackSince = 0;
    if (this.returning) {
      this.returning = false;
      return;
    }
    const target = readEntry(this.win.history.state) ?? this.adopt();
    const delta = target.stack.length - this.entry.stack.length;
    if (this.guarded && delta !== 0) {
      // The browser has already moved: return to the form and ask.
      this.returning = true;
      this.held = () => this.go(delta);
      this.win.history.go(-delta);
    } else {
      this.entry = target;
      this.held = null;
    }
    this.notify();
  };

  /** An address typed by hand makes an entry without our state. */
  private adopt(): EntryState {
    const entry = { stack: [...this.entry.stack, this.hashPath()], scroll: 0 };
    this.win.history.replaceState(entry, '', this.cleanUrl());
    return entry;
  }

  private hashPath(): string {
    const path = this.win.location.hash.slice(1) || paths.home;
    if (!path.startsWith(`${paths.connect}/`)) return path;
    this.linkCode = path.slice(paths.connect.length + 1);
    return paths.connect;
  }

  /** The address without the code, if it has one. */
  private cleanUrl(): string | undefined {
    return this.win.location.hash.startsWith(`#${paths.connect}/`) ? `#${paths.connect}` : undefined;
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

function readEntry(state: unknown): EntryState | undefined {
  const entry = state as Partial<EntryState> | null;
  return Array.isArray(entry?.stack) && entry.stack.length > 0 ? { stack: entry.stack, scroll: entry.scroll ?? 0 } : undefined;
}
