import { expect, test } from 'vitest';
import { Cpu, type CpuBus } from '../src/core/cpu.ts';

const NOP = 0xea;
const CLI = 0x58;
const SEI = 0x78;
const BRK = 0x00;
const NMI_HANDLER = 0x9000;
const IRQ_HANDLER = 0xa000;

/** 64 KiB of memory. Asks to be run every cycle, so lines can change at any moment. */
class FlatMemory implements CpuBus {
  readonly bytes = new Uint8Array(0x10000).fill(NOP);
  readonly ram = this.bytes.subarray(0, 0x800);
  readonly prg = this.bytes.subarray(0x8000);
  readonly prgBanks = Int32Array.of(0x0000, 0x2000, 0x4000, 0x6000);
  nmiLine = false;
  irqLine = false;
  readonly sampleAddress = -1;
  cycle = 0;
  /** Called at the end of every cycle. */
  onCycle: (cycle: number) => void = () => {};

  read(addr: number): number {
    return this.bytes[addr];
  }

  write(addr: number, value: number): void {
    this.bytes[addr] = value;
  }

  addTime(cycles: number): void {
    for (; cycles > 0; cycles--) this.onCycle(++this.cycle);
  }

  run(): number {
    return 1;
  }

  receiveSample(): void {}
}

function start(...program: number[]) {
  const bus = new FlatMemory();
  bus.bytes.set(program, 0x8000);
  bus.bytes.set([0x00, 0x90, 0x00, 0x80, 0x00, 0xa0], 0xfffa);
  const cpu = new Cpu(bus);
  cpu.reset();
  bus.cycle = 0;
  return { cpu, bus };
}

test('NMI is taken once per edge and costs 7 cycles', () => {
  const { cpu, bus } = start();
  bus.nmiLine = true;
  const before = cpu.cycles;
  cpu.step();
  expect(cpu.pc).toBe(NMI_HANDLER);
  expect(cpu.cycles - before).toBe(2 + 7);
  cpu.step();
  expect(cpu.pc).toBe(NMI_HANDLER + 1);
});

test('NMI on the last cycle of an instruction waits for the next one', () => {
  const { cpu, bus } = start();
  bus.onCycle = (cycle) => (bus.nmiLine = cycle >= 2);
  cpu.step();
  expect(cpu.pc).toBe(0x8001);
  cpu.step();
  expect(cpu.pc).toBe(NMI_HANDLER);
});

test('IRQ waits for the I flag, and CLI takes effect one instruction late', () => {
  const { cpu, bus } = start(NOP, CLI, NOP);
  bus.irqLine = true;
  cpu.step();
  cpu.step();
  expect(cpu.pc).toBe(0x8002);
  cpu.step();
  expect(cpu.pc).toBe(IRQ_HANDLER);
  expect(bus.bytes[0x1fb] & 0x30).toBe(0x20); // the pushed status has no B flag
});

test('NMI during BRK steals its vector but keeps the B flag', () => {
  const { cpu, bus } = start(BRK);
  bus.onCycle = (cycle) => (bus.nmiLine = cycle >= 3);
  cpu.step();
  expect(cpu.pc).toBe(NMI_HANDLER);
  expect(bus.bytes[0x1fb] & 0x30).toBe(0x30);
});

test('a second NMI edge does not postpone one that is already pending', () => {
  const { cpu, bus } = start(0xad, 0x00, 0x03); // LDA $0300, 4 cycles
  bus.onCycle = (cycle) => (bus.nmiLine = cycle === 2 || cycle >= 4);
  cpu.step();
  expect(cpu.pc).toBe(NMI_HANDLER);
});

test('SEI is too late to stop an IRQ that is already there', () => {
  const { cpu, bus } = start(CLI, SEI);
  cpu.step();
  bus.onCycle = (cycle) => (bus.irqLine = cycle >= 3);
  cpu.step();
  expect(cpu.pc).toBe(IRQ_HANDLER);
  expect(bus.bytes[0x1fb] & 0x04).toBe(0x04); // yet the pushed status has I set
});

test('an IRQ that goes away during the last cycle is still taken', () => {
  const { cpu, bus } = start(CLI, NOP);
  cpu.step();
  bus.onCycle = (cycle) => (bus.irqLine = cycle === 3);
  cpu.step();
  expect(cpu.pc).toBe(IRQ_HANDLER);
});

test.each([
  { arrives: 1, takenAfter: 1 },
  { arrives: 2, takenAfter: 2 },
])('IRQ in cycle $arrives of a short taken branch', ({ arrives, takenAfter }) => {
  const { cpu, bus } = start(CLI, 0xd0, 0x00, NOP); // BNE to the next instruction, 3 cycles
  cpu.step();
  bus.onCycle = (cycle) => (bus.irqLine = cycle >= 2 + arrives);
  for (let i = 1; i <= takenAfter; i++) {
    expect(cpu.pc).not.toBe(IRQ_HANDLER);
    cpu.step();
  }
  expect(cpu.pc).toBe(IRQ_HANDLER);
});
