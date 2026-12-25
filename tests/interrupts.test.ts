import { expect, test } from 'vitest';
import { Cpu, type CpuBus } from '../src/core/cpu.ts';

const NOP = 0xea;
const CLI = 0x58;
const BRK = 0x00;
const NMI_HANDLER = 0x9000;
const IRQ_HANDLER = 0xa000;

class FlatMemory implements CpuBus {
  nmiLine = false;
  irqLine = false;
  /** Asserts NMI during this access, counted from 1. */
  nmiAt = 0;
  accesses = 0;
  readonly bytes = new Uint8Array(0x10000).fill(NOP);

  read(addr: number): number {
    this.count();
    return this.bytes[addr];
  }

  write(addr: number, value: number): void {
    this.count();
    this.bytes[addr] = value;
  }

  private count(): void {
    if (++this.accesses === this.nmiAt) this.nmiLine = true;
  }
}

function start(...program: number[]) {
  const bus = new FlatMemory();
  bus.bytes.set(program, 0x8000);
  bus.bytes.set([0x00, 0x90, 0x00, 0x80, 0x00, 0xa0], 0xfffa);
  const cpu = new Cpu(bus);
  cpu.reset();
  bus.accesses = 0;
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
  bus.nmiAt = 2;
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
  bus.nmiAt = 3;
  cpu.step();
  expect(cpu.pc).toBe(NMI_HANDLER);
  expect(bus.bytes[0x1fb] & 0x30).toBe(0x30);
});
