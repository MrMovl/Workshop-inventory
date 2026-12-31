import type { AddressInfo } from 'node:net';
import { createApp } from './app.ts';
import { cleanUp } from './cleanup.ts';
import { readConfig, type Config } from './config.ts';
import { describeError } from './errors.ts';
import { DAY, Store } from './store.ts';

/** Less than the 10 seconds Docker waits before it kills. */
const GRACE_MS = 8000;

process.umask(0o077);
process.on('uncaughtException', (error) => {
  console.error(`Stopped: ${describeError(error)}`);
  process.exit(1);
});

const config = loadConfig();
const store = new Store(config);
const app = createApp(store);
const stopping = new AbortController();

app.server.listen(config.port, () => {
  console.log(`Listening on port ${(app.server.address() as AddressInfo).port}`);
});

let cleaning = tidy();
const timer = setInterval(() => {
  cleaning = cleaning.then(tidy);
}, DAY);

process.once('SIGTERM', stop);
process.once('SIGINT', stop);

function loadConfig(): Config {
  try {
    return readConfig(process.env);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}

async function tidy(): Promise<void> {
  try {
    await cleanUp(store, stopping.signal);
  } catch (error) {
    console.error(`Clean-up failed: ${describeError(error)}`);
  }
}

async function stop(): Promise<void> {
  clearInterval(timer);
  stopping.abort();
  await app.stop(GRACE_MS);
  await cleaning;
  store.close();
  console.log('Stopped');
}
