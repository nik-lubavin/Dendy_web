import { expect, test } from 'vitest';
import { Button, Controllers } from '../src/core/controllers.ts';
import { Nes } from '../src/core/nes.ts';
import { readTestRom } from './helpers/files.ts';
import { buildRom } from './helpers/rom-builder.ts';

test('pads are read one button at a time, then return 1', () => {
  const controllers = new Controllers();
  controllers.pads.set([Button.A | Button.Start | Button.Right, Button.B]);
  controllers.write(1);
  controllers.write(0);
  controllers.pads.fill(0); // too late: the state is already latched
  const read = (port: number) => Array.from({ length: 10 }, () => controllers.read(port));
  expect(read(0)).toEqual([1, 0, 0, 1, 0, 0, 0, 1, 1, 1]);
  expect(read(1)).toEqual([0, 1, 0, 0, 0, 0, 0, 0, 1, 1]);
});

test('while the strobe is high, pads keep returning A', () => {
  const controllers = new Controllers();
  controllers.write(1);
  expect(controllers.read(0)).toBe(0);
  controllers.pads[0] = Button.A;
  expect([controllers.read(0), controllers.read(0)]).toEqual([1, 1]);
});

/** A ROM that does nothing: JMP to itself. */
function idleRom() {
  const file = buildRom();
  file.set([0x4c, 0x00, 0xc0], 16);
  file.set([0x00, 0xc0, 0x00, 0xc0, 0x00, 0xc0], 16 + 0x3ffa);
  return file;
}

test.each([
  { region: 'ntsc', lines: 262, fps: 60.0988 },
  { region: 'dendy', lines: 312, fps: 50.007 },
] as const)('$region: $lines lines at $fps frames per second', ({ region, lines, fps }) => {
  const nes = new Nes(idleRom(), region);
  nes.runFrame(0, 0, { video: false, audio: false });
  const start = nes.cpu.cycles;
  for (let i = 0; i < 100; i++) nes.runFrame(0, 0, { video: false, audio: false });
  // Frames end on an instruction boundary, so allow for one JMP.
  expect(Math.abs(nes.cpu.cycles - start - (lines * 341 * 100) / 3)).toBeLessThanOrEqual(3);
  expect(nes.framesPerSecond).toBeCloseTo(fps, 3);
});

test.each(['ntsc', 'dendy'] as const)('%s: a second of frames has a second of sound', (region) => {
  const nes = new Nes(idleRom(), region);
  let length = 0;
  nes.runFrame(0, 0, { video: false, audio: true });
  for (let i = 0; i < 100; i++) {
    nes.runFrame(0, 0, { video: false, audio: true });
    length += nes.samples.length;
  }
  expect(Math.abs((length / 100) * nes.framesPerSecond - 48_000)).toBeLessThan(10);
  nes.runFrame(0, 0, { video: false, audio: false });
  expect(nes.samples).toHaveLength(0);
});

test('a game cannot tell whether its frames are drawn and heard', () => {
  const file = readTestRom('sprite_hit_tests_2005.10.05/09.timing_basics.nes');
  const [drawn, skipped] = [new Nes(file), new Nes(file)];
  for (let frame = 0; frame < 120; frame++) {
    drawn.runFrame(0, 0, { video: true, audio: true });
    skipped.runFrame(0, 0, { video: false, audio: false });
    expect(skipped.cpu.cycles).toBe(drawn.cpu.cycles);
    expect(skipped.cpu.pc).toBe(drawn.cpu.pc);
  }
  expect(skipped.bus.ram).toEqual(drawn.bus.ram);
});
