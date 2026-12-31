import { mkdirSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import { openDb, transaction } from './db.ts';

export const DB_FILE = 'shelfmate.db';
export const DAY = 24 * 60 * 60 * 1000;
/** How long old versions and unused photos are kept. */
export const KEEP = 30 * DAY;

export interface StoreOptions {
  dataDir: string;
  /** Bytes per space: photos and records with their history. */
  quota: number;
  /** Below this many free bytes on the disk nothing more is taken in. */
  minFree: number;
  now?: () => number;
}

/** The database and the folders beside it. */
export class Store {
  readonly db: DatabaseSync;
  readonly photoDir: string;
  readonly tempDir: string;
  readonly quota: number;
  readonly now: () => number;
  readonly #dataDir: string;
  readonly #minFree: number;
  readonly #statements = new Map<string, StatementSync>();

  constructor(options: StoreOptions) {
    this.#dataDir = options.dataDir;
    this.#minFree = options.minFree;
    this.quota = options.quota;
    this.now = options.now ?? Date.now;
    this.photoDir = join(options.dataDir, 'photos');
    this.tempDir = join(options.dataDir, 'tmp');
    for (const dir of [options.dataDir, this.photoDir, this.tempDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = openDb(join(options.dataDir, DB_FILE));
  }

  get<Row>(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.#statement(sql).get(...values) as Row | undefined;
  }

  all<Row>(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.#statement(sql).all(...values) as Row[];
  }

  /** Returns the number of changed rows. */
  run(sql: string, ...values: SQLInputValue[]): number {
    return Number(this.#statement(sql).run(...values).changes);
  }

  transaction<T>(run: () => T): T {
    return transaction(this.db, run);
  }

  diskIsLow(): boolean {
    const disk = statfsSync(this.#dataDir);
    return disk.bavail * disk.bsize < this.#minFree;
  }

  close(): void {
    this.#statements.clear();
    this.db.close();
  }

  #statement(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) this.#statements.set(sql, (statement = this.db.prepare(sql)));
    return statement;
  }
}
