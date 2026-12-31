import { isIP } from 'node:net';

const MAX_KEYS = 10_000;

/** Token buckets: `burst` calls at once, refilled evenly over `perMs`. */
export class RateLimiter {
  readonly #burst: number;
  readonly #perMs: number;
  readonly #buckets = new Map<string | number, { left: number; at: number }>();

  constructor(burst: number, perMs: number) {
    this.#burst = burst;
    this.#perMs = perMs;
  }

  /** Counts a call. Returns 0 if it may go ahead, otherwise the seconds to wait. */
  take(key: string | number, now: number): number {
    const before = this.#buckets.get(key);
    const passed = before ? Math.max(0, now - before.at) : 0;
    const left = before ? Math.min(this.#burst, before.left + (passed * this.#burst) / this.#perMs) : this.#burst;
    // Set again at the end of the map, so that the longest unused key is the first to go.
    this.#buckets.delete(key);
    this.#buckets.set(key, { left: left < 1 ? left : left - 1, at: now });
    if (this.#buckets.size > MAX_KEYS) this.#buckets.delete(this.#buckets.keys().next().value!);
    return left < 1 ? Math.ceil(((1 - left) * this.#perMs) / this.#burst / 1000) : 0;
  }

  get size(): number {
    return this.#buckets.size;
  }
}

/** Limits how many large bodies are in memory at once, in all and per device. */
export class Slots {
  readonly #total: number;
  readonly #perKey: number;
  readonly #used = new Map<number, number>();
  #sum = 0;

  constructor(total: number, perKey: number) {
    this.#total = total;
    this.#perKey = perKey;
  }

  /** Returns the function that frees the slot, or undefined if there is none. */
  take(key: number): (() => void) | undefined {
    const used = this.#used.get(key) ?? 0;
    if (this.#sum >= this.#total || used >= this.#perKey) return undefined;
    this.#used.set(key, used + 1);
    this.#sum++;
    return () => {
      const left = this.#used.get(key)! - 1;
      if (left) this.#used.set(key, left);
      else this.#used.delete(key);
      this.#sum--;
    };
  }
}

/** What counts as one client: an IPv4 address, or the /64 of an IPv6 address, which one household shares. */
export function clientKey(ip: string | string[] | undefined): string {
  if (typeof ip !== 'string') return 'unknown';
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version === 0) return 'unknown';
  const mapped = /^::ffff:([\d.]+)$/i.exec(ip)?.[1];
  if (mapped) return mapped;
  // The URL parser writes IPv6 addresses in one form, only `::` is left to fill.
  const short = new URL(`http://[${ip.split('%')[0]}]`).hostname.slice(1, -1);
  const [head = '', tail] = short.split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const groups = tail === undefined ? start : [...start, ...Array(8 - start.length - end.length).fill('0'), ...end];
  return groups.slice(0, 4).join(':');
}
