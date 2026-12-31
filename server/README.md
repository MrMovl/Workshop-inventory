# ShelfMate sync service

Optional backup for the web app, and the way to move an inventory to another device. What it does and
the API are described in [docs/sync.md](../docs/sync.md). One small Node process with SQLite, without
any packages at run time.

## Develop

Needs Node 26 or newer, which runs the TypeScript files directly. Run everything in this folder.

```sh
npm install        # only typescript and types
npm run dev        # keeps its data in ./data
npm test           # real HTTP against temporary folders
npm run typecheck
docker build -t shelfmate-server:dev . && scripts/smoke-test.sh shelfmate-server:dev
```

## Layout

- `src/server.ts`: start, daily clean-up, stop. `src/app.ts`: routes, limits, errors.
- `src/records.ts`: storing and reading changes, history, restoring to a time.
- `src/spaces.ts`: spaces, codes, devices. `src/photos.ts`: photo files. `src/cleanup.ts`: the 30 days.
- `src/changes.ts`: what a change may look like. `src/db.ts`: the schema.
- `src/cli.ts`: the operator's tool. `src/backup.ts`: backup and restore.

## Rules

- **Schema changes must be additive.** Append to `MIGRATIONS` in `src/db.ts`, never edit an entry. New
  columns are nullable or have a default. The image before must still run after an update.
- Only syntax that Node can strip: no enums, no parameter properties. `tsc` checks this.
- Never log addresses, tokens, codes, names or hashes. Unexpected errors go through `describeError`.
- No answer may tell a space whether another one has a photo.
- Rename or remove photo files only inside `store.transaction`: its lock also holds off the operator's tool.

## Configuration

Environment variables, all optional. There are no secrets.

| Name | Default | |
| --- | --- | --- |
| `PORT` | 3000 | |
| `DATA_DIR` | `/data` | Database and photos. The only folder the service writes to |
| `QUOTA_MB` | 1024 | For each space: photos and records with their history |
| `MIN_FREE_MB` | 1024 | With less free space on the disk, nothing more is taken in and `/healthz` answers 503 |

## Install

1. Get `server-image.tar.gz` and its `.sha256` from the release, then:

   ```sh
   sha256sum -c server-image.tar.gz.sha256
   docker load < server-image.tar.gz
   ```

2. Copy `docker-compose.example.yml` to `docker-compose.yml`, check the version, and `docker compose up -d`.
3. Let the web server pass on `/api/*` of the app's own address, before the fallback to `index.html`.
   For Caddy:

   ```caddyfile
   shelfmate.example.org {
     handle /api/* {
       # Above the limits of the service, which gives the better answers.
       request_body {
         max_size 2MB
       }
       reverse_proxy 127.0.0.1:3000 {
         header_up X-Real-IP {remote_host}
       }
     }
     handle {
       root * /srv/shelfmate
       try_files {path} /index.html
       file_server
     }
   }
   ```

   `X-Real-IP` must be set there: attempts to connect are limited by it. Without it, all
   clients share one limit and can lock each other out. The port must not be reachable from outside, or anyone could make it up.
   If the web server keeps an access log, consider leaving out `/api/*`.
4. Make a space and enter its code in the app:

   ```sh
   docker compose exec shelfmate-server node src/cli.ts create-space "Workshop"
   ```

`GET /healthz` is for monitoring on the machine itself, Docker uses it too.

To update, load the new image, change the version in `docker-compose.yml` and run `docker compose up -d`.
To go back, do the same with the old version.

## Operator's tool

`docker compose exec shelfmate-server node src/cli.ts <command>`, also while the service runs.

| Command | |
| --- | --- |
| `create-space <name>` | Prints the code, this once |
| `list` | Spaces with their number, contents and size |
| `new-code <space>` | Replaces the code and prints it, this once. Devices stay connected |
| `devices <space>` | Devices with their number |
| `revoke-device <device>` | Disconnects a device. Its data stays on it |
| `restore-space <space> <time> --yes` | Back to a time in the last 30 days, such as `2026-05-01T18:00:00Z`. All devices must connect again |
| `delete-space <space> --yes` | Deletes everything of a space |
| `backup <folder> [--allow-empty]` | See below |
| `restore-backup <folder>` | See below |

Exit codes: 0 done, 1 not done, 2 backup or restore done, but photos are missing or damaged.

If a code got into the wrong hands: `new-code`, then `devices` and `revoke-device`.

## Backup and restore

The backup runs beside the service, in a container of its own. The folder must belong to user 1000.

```sh
install -d -m 700 -o 1000 -g 1000 /srv/backup/shelfmate
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  -v shelfmate-data:/data -v /srv/backup/shelfmate:/backup \
  shelfmate-server:0.1.0 node src/cli.ts backup /backup
```

The folder then holds a consistent database and its photos. The next run checks the photos that are
there, copies new and damaged ones and removes those no longer needed. Exit code 2 means that the
service has lost photos; the backup is done then, but removes nothing. A backup with spaces is not
replaced by one without any, unless told so with `--allow-empty`. Only one backup at a time can write
into a folder. The folder is always the latest state, so let your usual backup keep
older ones. It contains everything in clear text: encrypt it before it leaves the machine.

To restore, stop the service and use a new, empty volume:

```sh
docker compose down
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  -v shelfmate-restored:/data -v /srv/backup/shelfmate:/backup:ro \
  shelfmate-server:0.1.0 node src/cli.ts restore-backup /backup
```

Then:

1. Put the name of the new volume into `docker-compose.yml` **and into the backup job**, and start again.
   A job that still reads the old volume would go on saving the old data over the backup.
2. If a code was replaced after the backup was made, the old one is valid again: run `new-code` for that space.
3. Connect all devices again. Their tokens are not restored, as the data lacks what they sent after the
   backup. If a device has newer data than the backup, make a new space for it: into an empty space, the
   app sends everything it has.
