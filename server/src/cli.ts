import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { backUp, restoreBackup, type BackupResult } from './backup.ts';
import { readConfig, type Config } from './config.ts';
import { sweepFiles } from './photos.ts';
import { summary } from './records.ts';
import { changeCode, createSpace, deleteSpace, removeDevice, restoreSpace } from './spaces.ts';
import { DB_FILE, Store } from './store.ts';

const USAGE = `Usage: node src/cli.ts <command>

  create-space <name>                  Make a space and print its code, this once
  list                                 Show all spaces
  new-code <space>                     Replace the code and print it, this once. Devices stay connected
  devices <space>                      Show the devices of a space
  revoke-device <device>               Disconnect a device
  restore-space <space> <time> --yes   Put a space back to a time in the last 30 days,
                                       such as 2026-05-01T18:00:00Z. All devices must connect again
  delete-space <space> --yes           Delete a space with its history and photos
  backup <folder> [--allow-empty]      Write a backup, also while the server runs. Without the flag, a
                                       backup with spaces is not replaced by one without any
  restore-backup <folder>              Fill the empty DATA_DIR from a backup, with the server stopped

<space> and <device> are the numbers from list and devices.
Exit codes: 0 done, 1 not done, 2 backup or restore done, but photos are missing or damaged.`;

const PHOTOS_LOST = 2;

/** The number of arguments of each command. */
const COMMANDS: Record<string, number> = {
  'create-space': 1,
  list: 0,
  'new-code': 1,
  devices: 1,
  'revoke-device': 1,
  'restore-space': 2,
  'delete-space': 1,
  backup: 1,
  'restore-backup': 1,
};

/** Runs one command and returns the exit code. Throws an Error with a message for the operator if it cannot. */
export async function runCommand(
  args: string[],
  config: Omit<Config, 'port'>,
  print: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { yes: { type: 'boolean' }, 'allow-empty': { type: 'boolean' } },
  });
  const [command = '', first = '', second = ''] = positionals;
  if (!Object.hasOwn(COMMANDS, command) || positionals.length !== COMMANDS[command]! + 1) throw new Error(USAGE);
  const confirm = (what: string) => {
    if (!values.yes) throw new Error(`This ${what}. Add --yes to go ahead.`);
  };

  // Before the store is opened, as that would put files into the empty folder.
  if (command === 'restore-backup') {
    const result = await restoreBackup(first, config.dataDir);
    print(`Restored ${result.photos} photos and the database. All devices must connect again.`);
    print('Codes replaced since the backup are valid again. If there were any, run new-code now.');
    return reportLost(result, print);
  }

  // Any other command with the wrong folder would find nothing and go on as if that were right.
  if (command !== 'create-space' && !existsSync(join(config.dataDir, DB_FILE))) {
    throw new Error(`There is no ${DB_FILE} in DATA_DIR (${config.dataDir})`);
  }
  const store = new Store(config);
  try {
    switch (command) {
      case 'create-space': {
        const name = first.trim();
        if (!name) throw new Error('The name is empty');
        const { id, code } = createSpace(store, name);
        print(`Space ${id}: ${name}`);
        print(`Code: ${code}`);
        print('The code is not shown again.');
        break;
      }
      case 'list':
        for (const space of store.all<SpaceRow>(
          'SELECT id, name, data_bytes + photo_bytes AS bytes FROM spaces ORDER BY id',
        )) {
          const { boxes, items, photos, lastChangeAt } = summary(store, space.id);
          print(
            `${space.id}  ${space.name}  ${boxes} boxes, ${items} items, ${photos} photos, ` +
              `${(space.bytes / 1024 / 1024).toFixed(1)} MB, last change ${time(lastChangeAt)}`,
          );
        }
        break;
      case 'new-code': {
        const code = changeCode(store, number(first));
        if (!code) throw new Error('No such space');
        print(`Code: ${code}`);
        print('The code is not shown again. The old one no longer works.');
        break;
      }
      case 'devices': {
        const space = number(first);
        requireSpace(store, space);
        const rows = store.all<DeviceRow>(
          'SELECT id, active, created_at, last_seen_at FROM devices WHERE space_id = ? ORDER BY id',
          space,
        );
        for (const row of rows) {
          print(
            `${row.id}  ${row.active ? 'active' : 'inactive'}, ` +
              `connected ${time(row.created_at)}, last seen ${time(row.last_seen_at)}`,
          );
        }
        break;
      }
      case 'revoke-device':
        if (!removeDevice(store, number(first))) throw new Error('No such device');
        print('Disconnected.');
        break;
      case 'restore-space': {
        const space = number(first);
        const then = readTime(second);
        requireSpace(store, space);
        confirm(`puts space ${space} back to ${time(then)} and disconnects its devices from writing`);
        print(`Changed ${restoreSpace(store, space, then)} records. All devices must connect again.`);
        break;
      }
      case 'delete-space': {
        const space = number(first);
        requireSpace(store, space);
        confirm(`deletes space ${space} with its history and photos for good`);
        deleteSpace(store, space);
        await sweepFiles(store);
        print('Deleted.');
        break;
      }
      case 'backup': {
        const result = await backUp(store, config.dataDir, first, values['allow-empty']);
        print(`Backup done: ${result.photos} photos, ${result.copied} of them new.`);
        return reportLost(result, print);
      }
    }
    return 0;
  } finally {
    store.close();
  }
}

interface SpaceRow {
  id: number;
  name: string;
  bytes: number;
}

interface DeviceRow {
  id: number;
  active: number;
  created_at: number;
  last_seen_at: number;
}

function requireSpace(store: Store, id: number): void {
  if (!store.get('SELECT 1 FROM spaces WHERE id = ?', id)) throw new Error('No such space');
}

function reportLost({ lost }: BackupResult, print: (line: string) => void): number {
  if (!lost) return 0;
  print(`Warning: ${lost} photos are missing or damaged in the source.`);
  return PHOTOS_LOST;
}

function number(text: string): number {
  if (!/^\d{1,15}$/.test(text)) throw new Error(`Not a number: ${text}`);
  return Number(text);
}

/** Only with a time zone, so that nobody restores to the wrong hour. */
function readTime(text: string): number {
  const value = Date.parse(text);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(text) || Number.isNaN(value)) {
    throw new Error('Give the time with its zone, such as 2026-05-01T18:00:00Z or 2026-05-01T20:00+02:00');
  }
  return value;
}

function time(ms: number | null): string {
  return ms === null ? 'never' : new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
}

if (import.meta.main) {
  process.umask(0o077);
  try {
    process.exitCode = await runCommand(process.argv.slice(2), readConfig(process.env), console.log);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
