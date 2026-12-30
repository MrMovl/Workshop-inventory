// Makes the app's version visible: `/version.json` next to the build and a
// `<meta name="app-version">` in index.html, which src/platform/version.ts reads.
// The version comes from web/package.json, the sha from git.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PACKAGE = fileURLToPath(new URL('../package.json', import.meta.url));

function readVersionInfo() {
  const { version } = JSON.parse(readFileSync(PACKAGE, 'utf8'));
  let sha;
  try {
    sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // no git at build time (a tarball build)
  }
  return sha ? { version, sha, label: `${version}+${sha}` } : { version, label: version };
}

export function versionPlugin() {
  const info = readVersionInfo();
  const json = `${JSON.stringify(info)}\n`;
  return {
    name: 'shelfmate-version',
    transformIndexHtml() {
      return [{ tag: 'meta', attrs: { name: 'app-version', content: info.label }, injectTo: 'head' }];
    },
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.setHeader('cache-control', 'no-store');
        res.end(json);
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: json });
    },
  };
}
