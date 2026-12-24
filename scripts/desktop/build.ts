/**
 * Builds the desktop app into apps/desktop/dist: main (ESM) + preload (CJS, sandbox-compatible) with esbuild,
 * the window (React) with Vite. Usage: node scripts/desktop/build.ts [--run]
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { build } from 'esbuild';
import { build as viteBuild } from 'vite';
import react from '@vitejs/plugin-react';

const root = path.resolve(import.meta.dirname, '..', '..');
const app = path.join(root, 'apps', 'desktop');
const out = path.join(app, 'dist');

await build({
  entryPoints: [path.join(app, 'main', 'main.ts')], outfile: path.join(out, 'main.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', external: ['electron'],
  sourcemap: 'linked', logLevel: 'warning',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
await build({
  entryPoints: [path.join(app, 'preload', 'preload.ts')], outfile: path.join(out, 'preload.cjs'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], logLevel: 'warning',
});
await viteBuild({
  root: path.join(app, 'renderer'), base: './', logLevel: 'warn', plugins: [react()],
  build: { outDir: path.join(out, 'renderer'), emptyOutDir: true, sourcemap: false, target: 'chrome130' },
});
console.log(`Desktop app built: ${out}`);

if (process.argv.includes('--run')) {
  const electron = (await import('electron')).default as unknown as string;
  spawnSync(electron, [path.join(out, 'main.mjs')], { stdio: 'inherit', cwd: root });
}
