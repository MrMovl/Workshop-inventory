import type { StoreOptions } from './store.ts';

const MB = 1024 * 1024;

export interface Config extends StoreOptions {
  port: number;
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  return {
    port: wholeNumber(env, 'PORT', 3000, 0, 65535),
    dataDir: env.DATA_DIR || '/data',
    quota: wholeNumber(env, 'QUOTA_MB', 1024, 1) * MB,
    minFree: wholeNumber(env, 'MIN_FREE_MB', 1024, 0) * MB,
  };
}

function wholeNumber(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max = 1e9): number {
  const text = env[name];
  if (text === undefined || text === '') return fallback;
  const value = Number(text);
  if (!/^\d+$/.test(text) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}
