import type { IncomingMessage } from 'node:http';
import { isObject } from './changes.ts';
import { ApiError } from './errors.ts';

/** What is read and thrown away after a refusal, so that the client gets to see the answer. */
const DISCARD_BYTES = 2 * 1024 * 1024;
const DISCARD_MS = 5000;

/** Reads at most `limit` bytes, whatever Content-Length says. */
export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new ApiError('tooLarge');
  const chunks: Buffer[] = [];
  let size = 0;
  // Not `for await`, which would destroy the connection when left early.
  await new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) {
        chunks.push(chunk);
        return;
      }
      req.pause();
      req.off('data', onData);
      reject(new ApiError('tooLarge'));
    };
    req.on('data', onData);
    req.once('end', resolve);
    req.once('error', reject);
  });
  return Buffer.concat(chunks, size);
}

export async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  const bytes = await readBody(req, limit);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ApiError('invalid');
  }
  if (!isObject(value)) throw new ApiError('invalid');
  return value;
}

/** Skips what is left of a body that nobody wants. Returns false if that is too much or takes too long. */
export async function discardBody(req: IncomingMessage): Promise<boolean> {
  if (req.readableEnded) return true;
  if (req.destroyed || Number(req.headers['content-length'] ?? 0) > DISCARD_BYTES) return false;
  return new Promise((resolve) => {
    let size = 0;
    const done = (complete: boolean) => {
      clearTimeout(timer);
      req.off('data', onData);
      if (!complete) req.pause();
      resolve(complete);
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > DISCARD_BYTES) done(false);
    };
    const timer = setTimeout(() => done(false), DISCARD_MS);
    req.on('data', onData);
    req.once('end', () => done(true));
    req.once('close', () => done(false));
    req.resume();
  });
}
