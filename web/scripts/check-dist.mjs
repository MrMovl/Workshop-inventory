// Fails the build if dist/ contains source maps, env files, unhashed names under assets/
// or inline scripts (the host's CSP blocks those), or lacks a file the host relies on or a licence.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const problems = [];
const scripts = [];

for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  const name = relative(dist, path);
  if (entry.name.endsWith('.map')) problems.push(`source map: ${name}`);
  if (entry.name.endsWith('.js')) scripts.push(path);
  if (/^\.env/.test(entry.name)) problems.push(`env file: ${name}`);
  if (/^assets[\\/]/.test(name) && !/-[\w-]{8}\.\w+$/.test(entry.name)) problems.push(`no hash in the name: ${name}`);
  if (/\.(js|css)$/.test(entry.name) && /sourceMappingURL=/.test(readFileSync(path, 'utf8'))) {
    problems.push(`source map reference: ${name}`);
  }
  if (entry.name.endsWith('.html') && /<script(?![^>]*\ssrc=)[^>]*>/i.test(readFileSync(path, 'utf8'))) {
    problems.push(`inline script: ${name}`);
  }
}
for (const name of ['index.html', 'sw.js', 'manifest.webmanifest', 'version.json', 'licenses.txt']) {
  if (!existsSync(join(dist, name))) problems.push(`missing: ${name}`);
}

// What is in the build must be in the list of licences. Workbox leaves its names in the code.
const names = new Set(Object.keys(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies));
for (const name of scripts) for (const [, part] of readFileSync(name, 'utf8').matchAll(/workbox:([a-z-]+):\d/g)) names.add(`workbox-${part}`);
const licenses = existsSync(join(dist, 'licenses.txt')) ? readFileSync(join(dist, 'licenses.txt'), 'utf8').split('\n') : [];
for (const name of names) if (!licenses.some((line) => line.startsWith(`${name} `) && line.endsWith(')'))) problems.push(`no licence: ${name}`);

if (problems.length) {
  console.error(`dist check failed:\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('dist check ok');
