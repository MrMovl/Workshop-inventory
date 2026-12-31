// Writes `/licenses.txt` into the build: the licence of every package whose code is in it.
import { readdirSync, readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MODULES = join(ROOT, 'node_modules');
// vite-plugin-pwa bundles these into sw.js by itself. scripts/check-dist.mjs notices if there are more.
const IN_SERVICE_WORKER = ['workbox-core', 'workbox-precaching', 'workbox-routing', 'workbox-strategies'];
// Code that a build tool adds, without a file of its own in node_modules.
const VIRTUAL = [
  [/virtual:pwa-register/, 'vite-plugin-pwa'],
  [/^\0vite\//, 'vite'],
  [/^\0commonjsHelpers/, 'vite'],
];

/** The package a module comes from, null for our own code. */
function packageOf(id) {
  const name = /^.*[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/?]+)/.exec(id)?.[1];
  if (name) return name.replace('\\', '/');
  const virtual = VIRTUAL.find(([pattern]) => pattern.test(id));
  if (virtual) return virtual[1];
  if (!normalize(id).startsWith(ROOT)) throw new Error(`Whose code is ${JSON.stringify(id)}? Add it to scripts/licenses-plugin.mjs`);
  return null;
}

function entry(name) {
  const folder = join(MODULES, name);
  const { version, license } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
  const files = readdirSync(folder).filter((file) => /^(licen[cs]e|notice|copying)/i.test(file)).sort();
  if (!files.some((file) => !/^notice/i.test(file))) throw new Error(`${name} has no licence file`);
  // Vite appends the licences of what it uses itself, which is not in our build.
  const texts = files.map((file) => readFileSync(join(folder, file), 'utf8').split(/^# Licenses of bundled dependencies/m)[0].trim());
  return [`${name} ${version} (${license})`, ...texts].join('\n\n');
}

export function licensesPlugin() {
  return {
    name: 'shelfmate-licenses',
    generateBundle(_options, bundle) {
      const names = new Set(IN_SERVICE_WORKER);
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const [id, { renderedLength }] of Object.entries(chunk.modules)) {
          const name = renderedLength > 0 && packageOf(id);
          if (name) names.add(name);
        }
      }
      const parts = ['ShelfMate contains software from the packages below. Thank you to everyone who made it.', ...[...names].sort().map(entry)];
      // With the byte order mark, browsers read it as UTF-8 even if the host does not say so.
      this.emitFile({ type: 'asset', fileName: 'licenses.txt', source: `\ufeff${parts.join(`\n\n${'-'.repeat(72)}\n\n`)}\n` });
    },
  };
}
