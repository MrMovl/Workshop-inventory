import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';
import { licensesPlugin } from './scripts/licenses-plugin.mjs';
import { versionPlugin } from './scripts/version-plugin.mjs';
import { colors } from './src/theme';

// The headers of the real host. `npm run preview` sends them too, so a violation shows up locally.
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

export default defineConfig({
  plugins: [
    react(),
    versionPlugin(),
    licensesPlugin(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      // public/ files are precached via globPatterns, so the manifest icons need no extra entries.
      includeManifestIcons: false,
      manifest: {
        id: '/',
        name: 'ShelfMate',
        short_name: 'ShelfMate',
        description: 'Workshop inventory that works offline.',
        lang: 'en',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: colors.paper,
        background_color: colors.paper,
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webp,woff2,txt}'],
        // Never precached: it must tell the version on the server, not the cached one.
        globIgnores: ['version.json'],
        navigateFallback: '/index.html',
        // A link to it must show the file, also if it is not in the cache.
        navigateFallbackDenylist: [/^\/licenses\.txt$/],
        cleanupOutdatedCaches: true,
        // One self-contained sw.js, no extra workbox file next to it.
        inlineWorkboxRuntime: true,
      },
    }),
  ],
  build: { sourcemap: false },
  preview: { headers: { 'Content-Security-Policy': contentSecurityPolicy } },
  test: { environment: 'node', include: ['test/**/*.test.ts'], setupFiles: ['fake-indexeddb/auto'] },
});
