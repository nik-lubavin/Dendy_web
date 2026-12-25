import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');

export function readTestRom(path: string): Uint8Array<ArrayBuffer> {
  const file = join(ROOT, 'tests/roms', path);
  if (!existsSync(file)) throw new Error(`${path} is missing: run "npm run test:roms" first`);
  return new Uint8Array(readFileSync(file));
}

/** Games are not in the repository, so tests that need one are skipped without it. */
export function findGame(name: string): string | null {
  const file = join(ROOT, 'rom', name);
  return existsSync(file) ? file : null;
}
