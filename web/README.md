# ShelfMate web app

ShelfMate as an installable web app for iPhone and Android. The app is static files only: no accounts,
no requests to other hosts. All data stays in the browser's IndexedDB on the device, unless the user
turns on automatic backup with a code. Then boxes, items and photos also go to the ShelfMate server
(`../server`, under `/api/` on the same origin). How that works is in `../docs/sync.md`.

## Develop

Needs Node 22 or newer. Run everything in this folder.

```sh
npm install
npm run dev        # dev server, without service worker
npm test           # vitest with fake-indexeddb
npm run typecheck
npm run build      # dist/, then scripts/check-dist.mjs checks it
npm run preview    # serves dist/ with the CSP of the real host
```

A build warning about `expo/tsconfig.base` is harmless. It comes from the Expo app's tsconfig one
folder up when its packages are not installed.

## Layout

- `src/storage`: Dexie database and the functions to read and change it. Screens read with `useLive`,
  which reads again after a failure (`recover.ts`).
- `src/backup`: export and import in the Android app's version 1 format, and the backup reminder.
- `src/sync`: optional sync. `index.ts` is all that screens use, `engine.ts` decides when to send,
  `connect.ts`, `pull.ts` and `push.ts` do the steps. Without a code it makes no request.
- `src/platform`: photos, camera, QR codes (`uqr` draws, `jsqr` reads), saving files, installation, persistent storage, updates, version.
- `src/i18n`: German and English texts. `en.ts` defines the keys.
- `src/router`: hash routes. `Router.ts` keeps the way back and holds it while a form has unsaved input.
- `src/screens`: the pages. `src/ui`: parts they share.
- `src/config.ts`: address of the Impressum page. While empty, no link is shown.
- `public`: icons, made once from `../assets/icon.png`.
- `test`: tests, with an Android backup in `test/fixtures`.

## Rules

- **Database changes must be additive.** Phones keep their data across updates. Never edit
  `version(1)` in `src/storage/db.ts`. Add a `version(2)` that only adds tables, indexes or fields,
  and let the code cope with rows that lack a new field.
- Change data only through `src/storage`, in one transaction that also calls `recordChanges` with
  every changed and deleted record. The backup reminder and sync depend on it.
- An open tab can still run the previous version on the new database. Sync notices its changes by the
  revision (`findUnmarkedChanges`).
- The code and the token of sync stay in the meta table: never in logs, errors, URLs or backup files.
  The one exception is the link in the QR code (`#/connect/<code>`): the router takes the code out of
  the address at once and keeps it in memory only. A link never connects without a tap.
- The scanner needs the camera: the host must not switch it off with a `Permissions-Policy` header.
- No inline scripts and nothing from other hosts: the host's CSP blocks both.
- No lazily loaded parts of the app: after an update in another tab, an open form stays on the old
  version until it is left, and the files of that version are no longer there.
- `licenses.txt` is made at build time (`scripts/licenses-plugin.mjs`) from the packages whose code is in the build.
- The host relies on the names `sw.js`, `manifest.webmanifest` and `version.json`, and on hashed
  names for everything in `/assets/`.
