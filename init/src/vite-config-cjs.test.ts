/**
 * `init` looked for four of the six config names that Vite loads. An app with `vite.config.cjs` or
 * `vite.config.cts` got a second config. Vite loads the second one first, so the app lost its own
 * aliases, plugins and server settings.
 */
import { describe, expect, it } from 'vitest';
import { memoryIo } from './memory-io.test-helpers.js';
import { VITE_IMPORT, VITE_REQUIRE } from './patch/vite-config.js';
import { runInit } from './run.js';

const OWN_VITE = { scripts: { dev: 'vite' }, devDependencies: { vite: '^8.0.0' } };
/** A workspace package whose root declares Vite. */
const ROOT_VITE = { scripts: { dev: 'vite' } };
const CJS = 'vite.config.cjs';

/** Runs `init` on an app with one config. Returns the configs it wrote and the lines it printed. */
function initOver(file: string, source: string, pkg: object = OWN_VITE) {
  const files = {
    'package.json': JSON.stringify(pkg),
    'index.html': '<div></div>',
    [file]: source,
  };
  const io = memoryIo(files);
  runInit({ cwd: '/project', port: undefined, mcp: false, dryRun: false, install: false }, io);
  const configs = Object.entries(io.written).filter(([name]) => name.startsWith('vite.config.'));
  return { configs: Object.fromEntries(configs), printed: io.lines.join('\n') };
}

describe('init on a CommonJS Vite config', () => {
  it.each([
    [CJS, VITE_REQUIRE, OWN_VITE],
    [CJS, VITE_REQUIRE, ROOT_VITE],
    ['vite.config.cts', VITE_IMPORT, OWN_VITE],
    ['vite.config.cts', VITE_IMPORT, ROOT_VITE],
  ])('adds the plugin to %s with `%s` and writes no second config', (file, load, pkg) => {
    const source = 'module.exports = { plugins: [legacy()] };\n';
    const { configs, printed } = initOver(file, source, pkg);
    expect(configs).toEqual({
      [file]: `${load}\nmodule.exports = { plugins: [reticle(), legacy()] };\n`,
    });
    expect(printed).toContain(`[✓] Vite plugin → ${file}`);
  });

  it.each([
    "module.exports = { base: '/app/' };\n",
    'module.exports = { ...base, css: { postcss: { plugins: [tailwind()] } } };\n',
  ])('leaves a config with no list of its own to a manual step: %j', (source) => {
    const { configs, printed } = initOver(CJS, source);
    expect(configs).toEqual({});
    expect(printed).toContain(VITE_REQUIRE);
  });

  it('gives the `require` line for a nested config that it cannot choose', () => {
    const pkg = { ...OWN_VITE, scripts: { dev: 'node dev.js' } };
    const { configs, printed } = initOver(`client/${CJS}`, 'module.exports = {};\n', pkg);
    expect(configs).toEqual({});
    expect(printed).toContain(VITE_REQUIRE);
  });
});
