// Puts the browser HUD, as one script, beside the HUD page: `hud-web/native-hud.js`.
//
// reticle-hud shows `hud-web/index.html`, which is the browser HUD itself (`mountNativeHud`), so
// the computer realm has the same HUD and the same pointer as a page. The script is built by
// @reticlehq/browser (`dist/native-hud.js`); `build` and `prepack` copy it here.
import { copyFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const browser = dirname(createRequire(import.meta.url).resolve('@reticlehq/browser/package.json'));
const from = join(browser, 'dist', 'native-hud.js');
if (!existsSync(from)) {
  throw new Error(`${from} is not built: build @reticlehq/browser first`);
}
copyFileSync(from, join(here, 'hud-web', 'native-hud.js'));
