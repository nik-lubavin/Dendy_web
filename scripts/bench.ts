import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Button } from '../src/core/controllers.ts';
import { type FrameOptions, Nes } from '../src/core/nes.ts';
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

interface Timing {
  average: number;
  worst: number;
}

const VISIBLE = { video: true, audio: true };
const HIDDEN = { video: false, audio: false };

function measureFrame(options: FrameOptions): Timing {
  const nes = new Nes(rom);
  for (let frame = 0; frame < WARM_UP_FRAMES; frame++) nes.runFrame(input(frame), 0, options);
  return time((frame) => nes.runFrame(input(frame), 0, options));
}

function time(run: (frame: number) => void): Timing {
  const times: number[] = [];
  for (let frame = WARM_UP_FRAMES; frame < WARM_UP_FRAMES + MEASURED_FRAMES; frame++) {
    const start = performance.now();
    run(frame);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return {
    average: times.reduce((sum, time) => sum + time, 0) / times.length,
    // The 99th percentile: the very slowest frames are garbage collection and other programs.
    worst: times[Math.floor(times.length * 0.99)],
  };
}

/** The same frames, but each one goes back as far as possible first. */
function measureRollback(): Timing {
  const nes = new Nes(rom);
  const states = Array.from({ length: ROLLBACK_FRAMES + 1 }, () => new Uint8Array(nes.stateSize));
  const save = (frame: number) => nes.saveState(states[frame % states.length]);
  for (let frame = 0; frame < WARM_UP_FRAMES; frame++) {
    save(frame);
    nes.runFrame(input(frame), 0, HIDDEN);
  }
  return time((frame) => {
    const from = frame - ROLLBACK_FRAMES;
    nes.loadState(states[from % states.length]);
    for (let past = from; past < frame; past++) {
      save(past);
      nes.runFrame(input(past), 0, HIDDEN);
    }
    save(frame);
    nes.runFrame(input(frame), 0, VISIBLE);
  });
}

function best(measure: () => Timing): Timing {
  const rounds = Array.from({ length: ROUNDS }, measure);
  return rounds.reduce((a, b) => (a.average < b.average ? a : b));
}
const report = (label: string, { average, worst }: Timing) =>
  console.log(`${label.padEnd(14)} ${average.toFixed(2)} ms average, ${worst.toFixed(2)} ms at the 99th percentile`);
report('drawn frame', best(() => measureFrame(VISIBLE)));
report('hidden frame', best(() => measureFrame(HIDDEN)));
report(`rollback by ${ROLLBACK_FRAMES}`, best(measureRollback));
