import { Nes } from '../../src/core/nes.ts';

const MAX_FRAMES = 60 * 60;
const RUNNING = 0x80;
const HIDDEN = { video: false, audio: false };

export interface Verdict {
  passed: boolean;
  details: string;
}

/** Newer ROMs report through $6000: a status byte, a signature, then text. `afterFrame` may interfere. */
export function runWithStatusByte(file: Uint8Array, afterFrame?: (nes: Nes) => void): Verdict {
  const nes = new Nes(file);
  const peek = (addr: number) => nes.mapper.cpuRead(addr, 0);
  const started = () => peek(0x6001) === 0xde && peek(0x6002) === 0xb0 && peek(0x6003) === 0x61;
  runUntil(nes, () => {
    afterFrame?.(nes);
    return started() && peek(0x6000) !== RUNNING;
  });

  let text = '';
  for (let addr = 0x6004; peek(addr) !== 0; addr++) text += String.fromCharCode(peek(addr));
  return { passed: peek(0x6000) === 0, details: text.trim() };
}

/** ROMs from 2005 keep a result code in zero page: 1 means passed, the readme lists the others. */
export function runWithResultCode(file: Uint8Array, resultAddr = 0xf8): Verdict {
  const nes = new Nes(file);
  // The code changes during the test and is final only once the ROM stops in "jmp *".
  runUntil(nes, () => {
    const { pc } = nes.cpu;
    const peek = (addr: number) => nes.mapper.cpuRead(addr, 0);
    return pc >= 0x8000 && peek(pc) === 0x4c && (peek(pc + 1) | (peek(pc + 2) << 8)) === pc;
  });
  const code = nes.bus.ram[resultAddr];
  return { passed: code === 1, details: `result code ${code}` };
}

/** ROMs that report only on the screen. Returns its text once `end` appears in it. */
export function runWithScreen(file: Uint8Array, end: RegExp): string {
  const nes = new Nes(file);
  let text = '';
  let frame = 0;
  runUntil(nes, () => {
    if (++frame % 10 !== 0) return false;
    text = readScreen(nes);
    return end.test(text);
  });
  return text;
}

/** These ROMs number their characters as in ASCII. Moves the PPU address, so use it only when the picture is off or final. */
function readScreen({ ppu }: Nes): string {
  ppu.readRegister(2);
  ppu.writeRegister(6, 0x20);
  ppu.writeRegister(6, 0x00);
  ppu.readRegister(7);
  const rows = Array.from({ length: 30 }, () =>
    String.fromCharCode(...Array.from({ length: 32 }, () => ppu.readRegister(7))).replaceAll('\0', ' ').trim(),
  );
  return rows.filter((row) => row !== '').join('\n');
}

function runUntil(nes: Nes, done: () => boolean): void {
  for (let frame = 0; frame < MAX_FRAMES; frame++) {
    nes.runFrame(0, 0, HIDDEN);
    if (nes.cpu.jammed) throw new Error(`CPU jammed at $${nes.cpu.pc.toString(16)}`);
    if (done()) return;
  }
  throw new Error(`The test ROM did not finish, PC = $${nes.cpu.pc.toString(16)}`);
}
