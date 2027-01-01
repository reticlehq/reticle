/**
 * Remove comments from the module `.js` files the package ships, and keep the `.d.ts` files as tsc
 * wrote them.
 *
 * The source is commented for the people who change it: often half of a file is prose. In the
 * published package that prose is weight in every install and in nobody's editor, because an editor
 * reads the documentation from the `.d.ts` files, which keep it. The 4.0 HUD (run bar, Spotlight)
 * took `@reticlehq/browser` over its yearly size budget by about 56 KB; the comments in `dist/*.js`
 * are about 65 KB.
 *
 * esbuild's transform keeps the code as it is, unminified, and keeps legal comments. The two bundles
 * that bundle-inject.mjs writes are already minified and are left alone.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

// fileURLToPath, not `.pathname`: on Windows the pathname is `/D:/...`, which no fs call can open.
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const MINIFIED = new Set(['reticle-inject.js', 'native-hud.js']);

function strip(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      strip(path);
    } else if (entry.name.endsWith('.js') && !MINIFIED.has(entry.name)) {
      const code = readFileSync(path, 'utf8');
      const out = transformSync(code, { loader: 'js', format: 'esm', legalComments: 'inline' });
      writeFileSync(path, out.code);
    }
  }
}

strip(DIST);
