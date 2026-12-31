# Sync

Optional and off until the user enters a code. Without a code nothing leaves the device.

Stage 1 (this document): automatic backup of one active device, and moving to another device.
Stage 2 (later): several active devices. The data model and API already allow for it.

The service lives in `server/`, the app in `web/`. The service is reached on the app's own origin
under `/api/v1`. The app must keep working fully when the service is down or unknown (404, HTML
answer, timeout).

## Terms

- **Space**: one inventory. Created by the operator with the command line tool, never by the API.
- **Code**: opens a space. 20 characters of Crockford base32 (100 random bits), shown as
  `ABCDE-FGHJK-MNPQR-STVWX`. Reading ignores case, spaces and dashes, and takes O as 0, I and L as 1.
  Stays valid until the operator makes a new one. The server stores only its hash.
- **Device token**: 32 random bytes, base64url, one per device, from `connect`. The server stores
  only its hash. Sent as `Authorization: Bearer <token>`, never in a URL.
- **Active device**: the only one that may write. Stage 1 has at most one per space.

## Records

`kind` is `category`, `box` or `item`. `uid` is a lower case UUID made on the device, unique in a space.

```ts
interface Change {
  kind: 'category' | 'box' | 'item';
  uid: string;
  updatedAt: number;          // ms since 1970, see below
  data: Data | null;          // null: deleted
}
// category: { name, color: '#RRGGBB', createdAt }
// box:      { name, description, category: uid | null, photo: hash | null, createdAt }
// item:     { box: uid, name, description, photo: hash | null, amount, createdAt }
```

`createdAt` is `YYYY-MM-DD HH:MM:SS` in UTC, as everywhere in the app. Limits as in
`web/src/storage/types.ts`: name 1 to 1000 characters, description 20000, amount a whole number from 1.
Unknown fields are refused. A photo is named by the lower case hex SHA-256 of its bytes.

The app sets `updatedAt` to `max(now, previous updatedAt + 1)`, so a clock set back loses nothing.
The server lowers values from the future to its own time, but never below stored + 1. It stores a
change if its `updatedAt` is at least the stored one, otherwise it lists it in `ignored`. Sending the
same change again is harmless and creates no new history. Each stored change gets the next `seq` of its space.

The server does not check that references (`box`, `category`) exist: changes come in parts. The app
copes with missing ones when it reads: an unknown category becomes none, items without a box are skipped and counted.

## API

JSON unless stated. Every answer carries `Cache-Control: no-store` (photos: `private, max-age=31536000,
immutable`) and `nosniff`. Errors are `{ "error": "<code>" }`. Any version the server no longer
speaks gives 410 `outdated`.

| Call | Body | Answer |
| --- | --- | --- |
| `POST /api/v1/connect` | `{ code }` | 201 `{ token, summary }`. Not active yet. 403 `badCode`, 429 `tooMany` |
| `GET /api/v1/status` | | `{ active, summary }` |
| `GET /api/v1/changes?after=0&limit=200` | | `{ changes: (Change & { seq })[], seq, more }` in `seq` order, latest state per record, tombstones included. `seq`: continue after this |
| `POST /api/v1/activate` | `{ seq }` | 200 `{ active: true }`; the previously active device stops being so. 409 `behind` if the space has moved past `seq`: read the changes again |
| `POST /api/v1/changes` | `{ changes }`, at most 200 and 1 MB | `{ seq, ignored: uid[] }`, all or nothing. 409 `inactive`, 400 `invalid`, 413 `tooLarge`, 507 `full` |
| `POST /api/v1/photos/missing` | `{ hashes }`, at most 500 | `{ missing: hash[] }` |
| `PUT /api/v1/photos/<hash>` | bytes, at most 500 KB, JPEG, PNG or WebP | 204, also if it is there already. 400 `invalid` if hash or type do not match, 409 `inactive`, 413, 507 |
| `GET /api/v1/photos/<hash>` | | bytes, only photos of the own space; 404 `notFound` |
| `DELETE /api/v1/device` | | 204, the token stops working |
| `GET /healthz` | | 200 `{ "ok": true }` when the database answers and the disk is writable, else 503 |

`summary` is `{ boxes, items, photos, seq, lastChangeAt: number | null }` and counts living records.
401 `unauthorized` for a missing, unknown or revoked token. 429 comes with `Retry-After`.

Photos are uploaded before the change that names them. Accepting a change whose photo is missing is fine.

Details:

- MB and KB count in 1024. More than 200 changes or 500 hashes give 413. A `limit` over 200 counts as 200.
- A page of changes may be shorter than `limit`, as it also ends at about 1 MB. Follow `more`, not the count.
- `activate` with a `seq` ahead of the space, and a known `uid` under another `kind`, give 400 `invalid`.
- Any call can answer 429 `tooMany` with `Retry-After`, or 500 `internal`.
- A full space still accepts deletions.
- Tombstones stay for good; only the old content goes.

## Keeping and removing

- Replaced and deleted versions stay in the history for 30 days, then go.
- A photo goes when no living record and no history entry has named it for 30 days (also uploads never used).
- Operator tool: create space, list, new code, devices, revoke device, delete space, restore a space to a
  time in the last 30 days (written as new changes; deactivates all devices, so the app has to connect again),
  consistent backup to a directory, restore from such a backup.

## The app

- Connecting: `connect`, then read everything including photos, then write it to the database in
  one transaction, then `activate`. On `behind` read the rest and try again.
  - Device empty: no question. Space empty: nothing is replaced, everything on the device is sent.
    `summary` counts no categories: an empty device takes those it finds, a device with data leaves
    the ones it does not know in the space.
  - Both have data: ask first. Either the space's data replaces the device's (offer to save a backup
    file before), or cancel, which calls `DELETE /device`. Merging comes with stage 2.
  - Before it replaces, the app asks again if no usable box or item came, if fewer than 90 % of the
    announced ones came, or if some can't be used. A space of which nothing can be read is never taken over.
- Sending: every change marks its record in the same transaction. Marked records are sent soon after a
  change, on start, when the app comes to the front and when the connection returns, with growing pauses
  after failures. A mark is cleared only if the record has not changed since it was read for sending.
  One tab sends at a time (Web Locks). Deletions go only when no change is left to send, so a box never
  goes before an item that was moved out of it. Disconnecting breaks off what is on its way, in all tabs.
- If the server ignores a change, the record gets a time just above the server's, here and there.
- Importing a backup file while connected counts as deleting what was there and adding what is new.
- 409 `inactive`: another device has taken over. The app says so and stops sending; its data stays.
  401: disconnected by the operator, likewise. Never delete local data for either.
- A wiped device has no token either, so an empty database is never sent as deletions.
- A photo whose bytes the browser has lost holds up nothing: the record is sent, naming the photo it has
  in the space already, if any, and the app shows it. When connecting, such a photo is downloaded again.
- Photos over 500 KB (from old backups) are made smaller for sending; the device keeps its own.
- The QR code holds `<origin>/#/connect/<code>`. The part after # does not reach any server. Opened outside
  the installed app on an iPhone, that page explains to scan from inside the app and offers to copy the code.
