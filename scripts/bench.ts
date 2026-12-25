import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Button } from '../src/core/controllers.ts';
import { Nes } from '../src/core/nes.ts';
import { extractRom } from '../src/web/rom-file.ts';

/** Measures how long one frame takes. Usage: npm run bench [-- path/to/game.zip] */

const DEFAULT_GAME = join(import.meta.dirname, '../rom/Contra (USA).zip');
const WARM_UP_FRAMES = 900;
const MEASURED_FRAMES = 1500;
const ROUNDS = 3;
/** The deepest rollback: this many hidden frames, then a visible one, all within one frame of real time. */
const ROLLBACK_FRAMES = 8;

const path = process.argv[2] ?? DEFAULT_GAME;
if (!existsSync(path)) throw new Error(`There is no game at ${path}`);
const rom = await extractRom(new Uint8Array(readFileSync(path)));

/** Gets past the title screen, then runs right, shooting and jumping. One more Start would pause the game. */
function input(frame: number): number {
  if (frame < 600) return frame % 100 < 6 ? Button.Start : 0;
  return Button.Right | (frame & 4 ? Button.B : 0) | (frame % 50 < 12 ? Button.A : 0);
}

function measure(visible: boolean): { average: number; worst: number } {
  const nes = new Nes(rom);
  const options = { video: visible, audio: visible };
  for (let frame = 0; frame < WARM_UP_FRAMES; frame++) nes.runFrame(input(frame), 0, options);
  const times: number[] = [];
  for (let frame = 0; frame < MEASURED_FRAMES; frame++) {
    const start = performance.now();
    nes.runFrame(input(WARM_UP_FRAMES + frame), 0, options);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return {
    average: times.reduce((sum, time) => sum + time, 0) / times.length,
    // The 99th percentile: the very slowest frames are garbage collection and other programs.
    worst: times[Math.floor(times.length * 0.99)],
  };
}

function best(visible: boolean): { average: number; worst: number } {
  const rounds = Array.from({ length: ROUNDS }, () => measure(visible));
  return rounds.reduce((a, b) => (a.average < b.average ? a : b));
}

const drawn = best(true);
const hidden = best(false);
const report = (label: string, average: number, worst: number) =>
  console.log(`${label.padEnd(20)} ${average.toFixed(2)} ms average, ${worst.toFixed(2)} ms at the 99th percentile`);
report('drawn frame', drawn.average, drawn.worst);
report('hidden frame', hidden.average, hidden.worst);
report(
  `rollback by ${ROLLBACK_FRAMES}`,
  hidden.average * ROLLBACK_FRAMES + drawn.average,
  hidden.worst * ROLLBACK_FRAMES + drawn.worst,
);
