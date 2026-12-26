import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

/** Changes with any change to the code that has to be the same for both players. */
function hashSharedCode(): number {
  const hash = createHash('sha256');
  for (const folder of ['src/core', 'src/netcode']) {
    const path = join(import.meta.dirname, folder);
    for (const file of readdirSync(path).sort()) hash.update(file).update(readFileSync(join(path, file)));
  }
  return hash.digest().readUInt32BE();
}

export default defineConfig({
  define: { __SHARED_CODE_VERSION__: hashSharedCode() },
  // Runs the server along with the page, in development too. Its debugger is off, because it needs a port
  // of its own, and Vite would not start if that was taken.
  plugins: [cloudflare({ inspectorPort: false })],
});
