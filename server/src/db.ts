import { DatabaseSync } from 'node:sqlite';

/**
 * Each entry brings the schema one version up. Only ever append here, and only add: tables, indexes,
 * or columns that are nullable or have a default. The image before must keep working on the new schema.
 */
const MIGRATIONS = [
  `
  CREATE TABLE spaces (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    code_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    seq INTEGER NOT NULL DEFAULT 0,
    last_change_at INTEGER,
    data_bytes INTEGER NOT NULL DEFAULT 0,
    photo_bytes INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE TABLE devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id INTEGER NOT NULL REFERENCES spaces ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    active INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX devices_space ON devices (space_id);

  -- The latest version of each record. data is the JSON text, NULL once deleted.
  CREATE TABLE records (
    space_id INTEGER NOT NULL REFERENCES spaces ON DELETE CASCADE,
    uid TEXT NOT NULL,
    kind TEXT NOT NULL,
    seq INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    stored_at INTEGER NOT NULL,
    data TEXT,
    photo TEXT,
    size INTEGER NOT NULL,
    PRIMARY KEY (space_id, uid)
  ) STRICT;
  CREATE UNIQUE INDEX records_seq ON records (space_id, seq);
  CREATE INDEX records_living ON records (space_id, kind) WHERE data IS NOT NULL;
  CREATE INDEX records_photo ON records (space_id, photo) WHERE photo IS NOT NULL;

  -- Earlier versions, valid from stored_at until replaced_at.
  CREATE TABLE history (
    id INTEGER PRIMARY KEY,
    space_id INTEGER NOT NULL REFERENCES spaces ON DELETE CASCADE,
    uid TEXT NOT NULL,
    seq INTEGER NOT NULL,
    stored_at INTEGER NOT NULL,
    replaced_at INTEGER NOT NULL,
    data TEXT,
    photo TEXT,
    size INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX history_record ON history (space_id, uid, seq);
  CREATE INDEX history_replaced ON history (replaced_at);
  CREATE INDEX history_photo ON history (space_id, photo) WHERE photo IS NOT NULL;

  -- Which space has which photo. The file is shared, but no space may notice.
  CREATE TABLE photos (
    space_id INTEGER NOT NULL REFERENCES spaces ON DELETE CASCADE,
    hash TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    unused_since INTEGER,
    PRIMARY KEY (space_id, hash)
  ) STRICT;
  CREATE INDEX photos_hash ON photos (hash);
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file, { timeout: 5000, enableForeignKeyConstraints: true });
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON');
    if (schemaVersion(db) < SCHEMA_VERSION) {
      transaction(db, () => {
        // Read again: the command line tool and the server may start together.
        for (const sql of MIGRATIONS.slice(schemaVersion(db))) db.exec(sql);
        db.exec(`PRAGMA user_version = ${Math.max(SCHEMA_VERSION, schemaVersion(db))}`);
      });
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Takes the write lock at once, so what `run` reads cannot change before it writes. Also holds off other processes. */
export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function schemaVersion(db: DatabaseSync): number {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version);
}
