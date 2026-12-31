// Connecting to a space, in steps, so that the user can be asked before anything is replaced.
import { getRevision } from '../storage/changes';
import type { ShelfDb } from '../storage/db';
import { type Connection, getConnection, putConnection } from './connection';
import type { SyncContext } from './context';
import { parseCode } from './code';
import { isSyncError, SyncError } from './errors';
import { markEverything } from './outbox';
import { dropStagedPhotos } from './photos';
import { applyNewer, type PullProgress, readSpace, replaceWithSpace, type Skipped } from './pull';
import type { SpaceSummary } from './wire';

/** Finishing: `spaceEmpty` sends all, `deviceEmpty` fetches all, `bothHaveData` replaces the device's data: ask first. */
export type Situation = 'spaceEmpty' | 'deviceEmpty' | 'bothHaveData';

export interface DeviceSummary {
  categories: number;
  boxes: number;
  items: number;
  photos: number;
}

export interface FinishOptions {
  /** Required for `bothHaveData`: the user agreed that the space's data replaces the device's. */
  replaceDevice?: boolean;
  onProgress?: (progress: PullProgress) => void;
}

export interface ConnectResult {
  /** `device`: this device's data goes to the space. `space`: the space's data is now on this device. */
  source: 'device' | 'space';
  skipped: Skipped;
}

const NOTHING_SKIPPED: Skipped = { items: 0, unreadable: 0, photos: 0 };

interface Device {
  summary: DeviceSummary;
  revision: number;
  /** Of a connection that has ended: taken over or revoked. */
  previousToken: string | undefined;
}

function readDevice(db: ShelfDb): Promise<Device> {
  return db.transaction('r', db.categories, db.boxes, db.items, db.meta, async () => {
    const connection = await getConnection(db);
    if (connection?.state === 'active' || connection?.state === 'activating') throw new SyncError('connected');
    // Counted by row: the photos table can hold downloads that belong to nothing yet.
    const photos = (await db.boxes.filter((row) => row.photoId !== null).count()) + (await db.items.filter((row) => row.photoId !== null).count());
    return {
      summary: { categories: await db.categories.count(), boxes: await db.boxes.count(), items: await db.items.count(), photos },
      revision: await getRevision(db),
      previousToken: connection?.token,
    };
  });
}

export class ConnectSession {
  private readonly control = new AbortController();
  private running: Promise<unknown> | undefined;
  private done = false;

  private constructor(
    private readonly context: SyncContext,
    private readonly code: string,
    private readonly token: string,
    /** What is in the space. Categories are not counted by the server. */
    public space: SpaceSummary,
    private state: Device,
  ) {}

  /** Asks the server for access with a code as typed. Nothing changes on this device. */
  static async start(context: SyncContext, codeText: string): Promise<ConnectSession> {
    const code = parseCode(codeText);
    if (!code) throw new SyncError('badCode');
    if (!globalThis.crypto?.subtle) throw new SyncError('unsupported');
    const device = await readDevice(context.db);
    const { token, summary } = await context.api.connect(code);
    return new ConnectSession(context, code, token, summary, device);
  }

  get device(): DeviceSummary {
    return this.state.summary;
  }

  get situation(): Situation {
    if (this.space.boxes + this.space.items === 0) return 'spaceEmpty';
    const { categories, boxes, items } = this.state.summary;
    return categories + boxes + items === 0 ? 'deviceEmpty' : 'bothHaveData';
  }

  /**
   * Carries out what `situation` says. After an error the device's data is as it was, and finish can be
   * called again. With `deviceChanged` or `spaceChanged` the summaries are new: ask again.
   */
  async finish(opts: FinishOptions = {}): Promise<ConnectResult> {
    if (this.control.signal.aborted) throw new SyncError('cancelled');
    if (this.running || this.done) throw new SyncError('connected');
    const situation = this.situation;
    if (situation === 'bothHaveData' && !opts.replaceDevice) throw new SyncError('askFirst');
    const work = situation === 'spaceEmpty' ? this.sendAll() : this.fetchAll(opts.onProgress ?? (() => undefined));
    this.running = work;
    try {
      const result = await work;
      this.done = true;
      return result;
    } catch (error) {
      if (isSyncError(error, 'deviceChanged')) this.state = await readDevice(this.context.db);
      throw error;
    } finally {
      this.running = undefined;
    }
  }

  /** Stops and gives the access back. Returns false if it is too late, because the device is connected already. */
  async cancel(): Promise<boolean> {
    this.control.abort();
    await this.running?.catch(() => undefined);
    if (this.done) return false;
    await dropStagedPhotos(this.context.db, 'all');
    // Without a connection the token stays behind on the server. It opens nothing that the code does not.
    await this.context.api.removeDevice(this.token).catch(() => undefined);
    return true;
  }

  private connection(state: Connection['state'], seq: number): Connection {
    return { code: this.code, token: this.token, state, seq, lastSuccessAt: null };
  }

  private async fetchAll(onProgress: (progress: PullProgress) => void): Promise<ConnectResult> {
    const { db, api } = this.context;
    const { signal } = this.control;
    const total = this.space.boxes + this.space.items;
    onProgress({ phase: 'records', done: 0, total });
    const content = await readSpace(api, this.token, 0, signal, (done) => onProgress({ phase: 'records', done: Math.min(done, total), total }));
    const skipped = await replaceWithSpace(db, api, content, {
      connection: this.connection('activating', content.seq),
      revision: this.state.revision,
      previousToken: this.state.previousToken,
      signal,
      report: onProgress,
    });
    return { source: 'space', skipped };
  }

  private async sendAll(): Promise<ConnectResult> {
    const { db, api } = this.context;
    const { signal } = this.control;
    // An empty space can still know records of this device, as deleted ones, and hold categories.
    const { records, seq } = await readSpace(api, this.token, 0, signal);
    if ([...records.values()].some(({ kind, data }) => data && kind !== 'category')) await this.lookAgain();
    try {
      await api.activate(this.token, seq, signal);
    } catch (error) {
      if (isSyncError(error, 'behind', 'invalid')) await this.lookAgain();
      throw error;
    }
    await db.transaction('rw', [db.categories, db.boxes, db.items, db.meta, db.outbox, db.synced], async () => {
      const before = await getConnection(db);
      if (before?.token !== this.state.previousToken) throw new SyncError('deviceChanged');
      await Promise.all([db.outbox.clear(), db.synced.clear()]);
      await db.synced.bulkPut([...records.values()].filter(({ data }) => data).map(({ uid, kind }) => ({ uid, kind })));
      await markEverything(db, (uid) => records.get(uid)?.updatedAt ?? 0);
      await putConnection(db, this.connection('active', seq));
    });
    return { source: 'device', skipped: NOTHING_SKIPPED };
  }

  /** The space is not what the user was told. */
  private async lookAgain(): Promise<never> {
    this.space = (await this.context.api.status(this.token, this.control.signal)).summary;
    throw new SyncError('spaceChanged');
  }
}

/** Makes this device the one that writes, once its data is that of the space. */
export async function activate({ db, api, signal }: SyncContext, connection: Connection): Promise<void> {
  const { token } = connection;
  let { seq } = connection;
  for (let attempt = 1; ; attempt++) {
    try {
      await api.activate(token, seq, signal);
      break;
    } catch (error) {
      // The space is older than what was read from it: the operator has restored it. To connect again is
      // up to the user, since the data here can be newer.
      if (isSyncError(error, 'invalid')) throw new SyncError('inactive');
      // The other device is sending just now.
      if (!isSyncError(error, 'behind') || attempt === 5) throw error;
      const content = await readSpace(api, token, seq, signal);
      await applyNewer(db, api, token, content, signal);
      seq = content.seq;
    }
  }
}
